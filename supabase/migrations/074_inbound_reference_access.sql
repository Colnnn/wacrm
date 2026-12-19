-- Backend-only capability table. A trusted integration issues a fresh claim
-- for one source after checking its own scope, binding and destination.
CREATE TABLE public.inbound_file_grants (
  ticket uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  source_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at>issued_at AND expires_at<=issued_at+interval '90 seconds')
);
ALTER TABLE public.inbound_file_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbound_file_grants FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.take_inbound_file(p_account uuid,p_claim uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  WITH grant_row AS (
    DELETE FROM public.inbound_file_grants
      WHERE ticket=p_claim AND account_id=p_account AND expires_at>clock_timestamp()
      RETURNING *
  )
  SELECT jsonb_build_object(
    'path',m.media_url,'sha256',m.inbound_reference->>'sha256',
    'mime',lower(btrim(split_part(m.media_type,';',1)))
  )
  FROM grant_row g
  JOIN public.conversations c ON (c.account_id,c.id,c.contact_id)=(g.account_id,g.conversation_id,g.contact_id)
  JOIN public.contacts p ON (p.account_id,p.id)=(c.account_id,c.contact_id)
  JOIN public.messages m ON m.conversation_id=c.id AND m.id=g.source_id
  WHERE m.sender_type='customer' AND NOT m.ai_generated AND m.status IN ('sent','delivered','read')
    AND m.message_id IS NOT NULL AND m.content_type IN ('image','document')
    AND m.inbound_reference->>'kind'=m.content_type
    AND m.inbound_reference->>'sha256'=g.expected_sha256
    AND (m.content_type='document' OR lower(m.media_type) LIKE 'image/%')
    AND EXISTS (SELECT FROM public.whatsapp_config wc WHERE wc.account_id=g.account_id AND wc.mirror_inbound_media)
$$;
REVOKE ALL ON FUNCTION public.take_inbound_file(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.take_inbound_file(uuid,uuid) TO service_role;

-- Keep a review even if no eligible recipient is currently available.
CREATE TABLE public.inbound_reference_reviews (
  source_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  slot integer NOT NULL CHECK (slot BETWEEN 0 AND 8),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('clarify','ambiguous','unsupported','unavailable','conflict')),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz,
  PRIMARY KEY (source_id,slot)
);
CREATE INDEX inbound_reference_open ON public.inbound_reference_reviews(account_id,conversation_id)
  WHERE resolved_at IS NULL;
ALTER TABLE public.inbound_reference_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbound_reference_reviews FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.notifications DROP CONSTRAINT notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned','reference_review'));

CREATE FUNCTION public.review_inbound_reference(
  p_account uuid,p_conversation uuid,p_contact uuid,p_source uuid,p_slot int,p_reason text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  c public.conversations;
  inbound public.messages;
  target uuid;
BEGIN
  SELECT * INTO STRICT c FROM public.conversations
    WHERE (account_id,id,contact_id)=(p_account,p_conversation,p_contact) FOR UPDATE;
  SELECT * INTO STRICT inbound FROM public.messages
    WHERE id=p_source AND conversation_id=c.id AND sender_type='customer'
      AND NOT ai_generated AND status IN ('sent','delivered','read')
      AND inbound_reference->>'kind' IN ('image','document','text')
      AND message_id IS NOT NULL;
  INSERT INTO public.inbound_reference_reviews(source_id,slot,account_id,conversation_id,reason)
    VALUES(inbound.id,p_slot,c.account_id,c.id,p_reason)
    ON CONFLICT(source_id,slot) DO UPDATE SET reason=excluded.reason,resolved_at=NULL;

  -- A background transfer failure must never change ownership or send a reply.
  SELECT user_id INTO target FROM public.profiles
    WHERE account_id=c.account_id AND account_role IN ('owner','admin','agent')
      AND user_id=coalesce(c.assigned_agent_id,
        (SELECT handoff_agent_id FROM public.ai_configs WHERE account_id=c.account_id AND is_active))
    LIMIT 1;
  IF p_reason='clarify' AND target IS NOT NULL AND c.assigned_agent_id IS NULL
    AND NOT c.ai_autoreply_disabled AND c.status<>'closed'
    AND inbound.created_at>clock_timestamp()-interval '24 hours'
    AND inbound.created_at<=clock_timestamp()-interval '5 minutes'
    AND NOT EXISTS (SELECT FROM public.messages m WHERE m.conversation_id=c.id
        AND m.id<>inbound.id AND m.created_at>=inbound.created_at AND m.status<>'failed'
        AND NOT (m.sender_type='customer' AND m.created_at<=clock_timestamp()-interval '5 minutes'
          AND coalesce((m.inbound_reference->>'silent')::boolean,false)))
  THEN
    UPDATE public.conversations SET assigned_agent_id=target,ai_autoreply_disabled=true
      WHERE id=c.id;
  END IF;
  -- The assignment trigger may already have alerted this manager for a batch.
  IF p_reason='clarify' AND EXISTS (SELECT FROM public.notifications WHERE account_id=c.account_id AND conversation_id=c.id
    AND user_id=target AND type='conversation_assigned' AND created_at>=transaction_timestamp())
    THEN RETURN; END IF;

  INSERT INTO public.notifications(account_id,user_id,type,conversation_id,contact_id,title,body)
    SELECT c.account_id,p.user_id,'reference_review',c.id,c.contact_id,
      'Customer reference needs review',
      'Open the conversation to confirm the intended job or request a usable file.'
    FROM public.profiles p
    WHERE p.account_id=c.account_id
      AND (p.user_id=target OR (target IS NULL AND p.account_role IN ('owner','admin')))
      AND NOT EXISTS (SELECT FROM public.notifications n
        WHERE n.account_id=c.account_id AND n.user_id=p.user_id AND n.conversation_id=c.id
          AND n.type='reference_review' AND n.read_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION public.review_inbound_reference(uuid,uuid,uuid,uuid,integer,text)
  FROM PUBLIC,anon,authenticated,service_role;
