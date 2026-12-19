-- One durable event per triggering inbound. Only backend RPCs can write it.
-- Re-enabling a conversation allows a later inbound to start a new handoff.
CREATE TABLE public.ai_handoff_events (
  source_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  manager_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (reason IN ('assistant','reply_limit','provider_error','rate_limit','quote_guard','no_output')),
  ack_state text NOT NULL DEFAULT 'pending'
    CHECK (ack_state IN ('pending','suppressed','sending','sent','uncertain','unassigned')),
  ack_message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ai_handoff_conversation ON public.ai_handoff_events (account_id,conversation_id,created_at DESC);
ALTER TABLE public.ai_handoff_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_handoff_events FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.route_ai_handoff(
  p_account uuid, p_conversation uuid, p_contact uuid, p_inbound text,
  p_reason text, p_summary text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.conversations;
  target uuid;
  inbound public.messages;
  cap integer;
BEGIN
  SELECT * INTO c FROM public.conversations
    WHERE (account_id,id,contact_id)=(p_account,p_conversation,p_contact)
    FOR UPDATE;
  IF NOT FOUND OR c.ai_autoreply_disabled OR c.assigned_agent_id IS NOT NULL OR c.status='closed'
    THEN RETURN NULL; END IF;
  SELECT handoff_agent_id,auto_reply_max_per_conversation INTO target,cap FROM public.ai_configs
    WHERE account_id=p_account AND is_active AND auto_reply_enabled FOR SHARE;
  IF NOT FOUND OR (p_reason='reply_limit' AND c.ai_reply_count<cap) THEN RETURN NULL; END IF;

  SELECT * INTO inbound FROM public.messages
    WHERE conversation_id=p_conversation AND message_id=p_inbound AND sender_type='customer'
      AND NOT ai_generated AND status IN ('sent','delivered','read')
      AND created_at>clock_timestamp()-interval '24 hours';
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM public.messages m WHERE m.conversation_id=c.id AND m.id<>inbound.id
      AND m.status<>'failed' AND m.created_at>=inbound.created_at
  ) THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT FROM public.profiles WHERE account_id=p_account AND user_id=target
                 AND account_role IN ('owner','admin','agent'))
    THEN target := NULL; END IF;
  INSERT INTO public.ai_handoff_events(source_id,account_id,conversation_id,contact_id,manager_id,reason,ack_state)
    VALUES(inbound.id,p_account,c.id,p_contact,target,p_reason,CASE WHEN target IS NULL THEN 'unassigned' ELSE 'pending' END)
    ON CONFLICT (source_id) DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Existing on_conversation_assigned emits the manager's in-app alert.
  UPDATE public.conversations SET ai_autoreply_disabled=true, assigned_agent_id=target,
    ai_handoff_summary=left(coalesce(nullif(btrim(p_summary),''),'Human review needed'),600)
    WHERE id=c.id;
  IF target IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.notifications WHERE account_id=p_account AND conversation_id=c.id
      AND user_id=target AND type='conversation_assigned' AND created_at>=transaction_timestamp()
  ) THEN
    -- The existing trigger catches errors. Do not claim a successful route silently.
    INSERT INTO public.notifications(account_id,user_id,type,conversation_id,contact_id,title,body)
      VALUES(p_account,target,'conversation_assigned',c.id,p_contact,'New conversation assigned',
        'The enquiry assistant paused. Please review this conversation.');
  END IF;
  RETURN jsonb_build_object('source_id',inbound.id,'assigned',target IS NOT NULL);
END $$;

-- Claim at the actual send boundary after credential and recipient lookup.
-- Changing ownership, re-enabling replies, or any intervening reply cancels it.
CREATE FUNCTION public.claim_ai_handoff_ack(p_account uuid,p_conversation uuid,p_source uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  allowed boolean;
  c public.conversations;
BEGIN
  SELECT * INTO c FROM public.conversations
    WHERE account_id=p_account AND id=p_conversation FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT c.ai_autoreply_disabled AND c.status<>'closed' AND c.assigned_agent_id=h.manager_id
    AND c.contact_id=h.contact_id AND h.manager_id IS NOT NULL
    AND EXISTS (SELECT FROM public.profiles WHERE account_id=p_account AND user_id=h.manager_id
                AND account_role IN ('owner','admin','agent'))
    AND EXISTS (SELECT FROM public.ai_configs WHERE account_id=p_account AND is_active AND auto_reply_enabled
      AND handoff_agent_id=h.manager_id)
    AND m.created_at>clock_timestamp()-interval '24 hours'
    AND NOT EXISTS (SELECT FROM public.messages newer WHERE newer.conversation_id=c.id
      AND newer.id<>m.id AND newer.created_at>=m.created_at AND newer.status<>'failed')
    INTO allowed
    FROM public.ai_handoff_events h JOIN public.messages m ON m.id=h.source_id AND m.conversation_id=c.id
    WHERE h.source_id=p_source AND h.conversation_id=c.id AND h.account_id=p_account AND h.ack_state='pending'
    FOR UPDATE OF h;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.ai_handoff_events SET ack_state=CASE WHEN allowed THEN 'sending' ELSE 'suppressed' END
    WHERE source_id=p_source;
  RETURN coalesce(allowed,false);
END $$;

-- An uncertain provider result must be reconciled in Inbox, never retried blindly.
CREATE FUNCTION public.finish_ai_handoff_ack(p_account uuid,p_conversation uuid,p_source uuid,p_outbound text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  sent_id uuid;
BEGIN
  SELECT id INTO sent_id FROM public.messages
    WHERE conversation_id=p_conversation AND message_id=p_outbound AND sender_type='bot'
      AND ai_generated AND status IN ('sent','delivered','read');
  UPDATE public.ai_handoff_events SET ack_message_id=sent_id,
    ack_state=CASE WHEN sent_id IS NULL THEN 'uncertain' ELSE 'sent' END
    WHERE source_id=p_source AND account_id=p_account AND conversation_id=p_conversation
      AND ack_state='sending';
  RETURN FOUND AND sent_id IS NOT NULL;
END $$;

REVOKE ALL ON FUNCTION public.route_ai_handoff(uuid,uuid,uuid,text,text,text),
  public.claim_ai_handoff_ack(uuid,uuid,uuid),public.finish_ai_handoff_ack(uuid,uuid,uuid,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.route_ai_handoff(uuid,uuid,uuid,text,text,text),
  public.claim_ai_handoff_ack(uuid,uuid,uuid),public.finish_ai_handoff_ack(uuid,uuid,uuid,text)
  TO service_role;
