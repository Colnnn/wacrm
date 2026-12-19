-- Only opted-in webhook deliveries supply this metadata. Existing rows are
-- intentionally not inferred from a filename or the normalized content type.
ALTER TABLE public.messages
  ADD COLUMN inbound_reference jsonb,
  ADD COLUMN inbound_reply_claimed_at timestamptz,
  ADD CONSTRAINT inbound_customer_metadata CHECK (
    inbound_reference IS NULL OR (
      sender_type='customer' AND NOT ai_generated AND jsonb_typeof(inbound_reference)='object'
      AND inbound_reference ? 'kind' AND inbound_reference ? 'silent'
      AND jsonb_typeof(inbound_reference->'silent')='boolean'
    )
  );

-- Preserve the old suppression rule for unmarked turns. In opted-in threads
-- only a verified silent customer upload may follow an unanswered request.
CREATE FUNCTION public.inbound_turn_current(i public.messages)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT i.inbound_reply_claimed_at IS NULL
    AND NOT coalesce((i.inbound_reference->>'silent')::boolean,false)
    AND NOT EXISTS (
      SELECT FROM public.messages m WHERE m.conversation_id=i.conversation_id AND m.id<>i.id
        AND m.status<>'failed' AND m.created_at>=i.created_at
        -- Provider timestamps have only second precision. Match the context
        -- ordering for a tie. A human response or an earlier claim always wins.
        AND NOT (i.inbound_reference IS NOT NULL AND m.sender_type='customer'
          AND m.inbound_reference IS NOT NULL AND m.inbound_reply_claimed_at IS NULL
          AND ((m.inbound_reference->>'silent')::boolean
            OR (m.created_at=i.created_at AND m.id<i.id)))
    )
$$;

CREATE FUNCTION public.inbound_turn_context(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text,p_limit int
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH current_turn AS (
    SELECT i.id FROM public.messages i JOIN public.conversations c ON i.conversation_id=c.id
    WHERE (c.account_id,c.id,c.contact_id)=(p_account,p_conversation,p_contact)
      AND c.status<>'closed' AND c.assigned_agent_id IS NULL AND NOT c.ai_autoreply_disabled
      AND i.message_id=p_inbound AND i.sender_type='customer' AND NOT i.ai_generated
      AND i.inbound_reference->>'kind' IN ('text','image','document')
      AND i.status IN ('sent','delivered','read') AND i.inbound_reply_claimed_at IS NULL
      AND i.created_at>clock_timestamp()-interval '24 hours' AND public.inbound_turn_current(i)
  ), history AS (
    SELECT m.id,m.message_id,m.sender_type,m.created_at,
      CASE WHEN m.content_type='text' THEN m.content_text ELSE m.inbound_reference->>'caption' END AS content
    FROM public.messages m WHERE EXISTS(SELECT FROM current_turn)
      AND m.conversation_id=p_conversation AND m.status<>'failed'
      AND (m.content_type='text' OR (m.sender_type='customer'
        AND m.inbound_reference->>'kind' IN ('image','document')))
      AND NOT coalesce((m.inbound_reference->>'silent')::boolean,false)
    ORDER BY m.created_at DESC,m.id DESC LIMIT least(100,greatest(1,p_limit))
  )
  SELECT jsonb_agg(jsonb_build_object('message_id',message_id,'sender_type',sender_type,'content',content)
                   ORDER BY created_at,id) FROM history
$$;

CREATE FUNCTION public.claim_inbound_turn(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  c public.conversations;
  cap integer;
BEGIN
  SELECT * INTO c FROM public.conversations
    WHERE (account_id,id,contact_id)=(p_account,p_conversation,p_contact) FOR UPDATE;
  IF NOT FOUND OR c.ai_autoreply_disabled OR c.assigned_agent_id IS NOT NULL OR c.status='closed'
    THEN RETURN false; END IF;
  SELECT auto_reply_max_per_conversation INTO cap FROM public.ai_configs
    WHERE account_id=p_account AND is_active AND auto_reply_enabled FOR SHARE;
  IF cap IS NULL OR c.ai_reply_count>=cap THEN RETURN false; END IF;
  UPDATE public.messages i SET inbound_reply_claimed_at=clock_timestamp()
    WHERE i.conversation_id=c.id AND i.message_id=p_inbound AND i.sender_type='customer' AND NOT i.ai_generated
      AND i.inbound_reference->>'kind' IN ('text','image','document') AND i.inbound_reply_claimed_at IS NULL
      AND i.status IN ('sent','delivered','read') AND i.created_at>clock_timestamp()-interval '24 hours'
      AND public.inbound_turn_current(i);
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.conversations SET ai_reply_count=ai_reply_count+1 WHERE id=c.id;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.inbound_turn_current(public.messages),
  public.inbound_turn_context(uuid,uuid,uuid,text,integer), public.claim_inbound_turn(uuid,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inbound_turn_context(uuid,uuid,uuid,text,integer),
  public.claim_inbound_turn(uuid,uuid,uuid,text) TO service_role;

-- Keep routing and the final acknowledgement on the exact same turn rule.
CREATE OR REPLACE FUNCTION public.route_ai_handoff(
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
  IF NOT FOUND OR NOT public.inbound_turn_current(inbound) THEN RETURN NULL; END IF;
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
CREATE OR REPLACE FUNCTION public.claim_ai_handoff_ack(p_account uuid,p_conversation uuid,p_source uuid)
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
    AND public.inbound_turn_current(m)
    INTO allowed
    FROM public.ai_handoff_events h JOIN public.messages m ON m.id=h.source_id AND m.conversation_id=c.id
    WHERE h.source_id=p_source AND h.conversation_id=c.id AND h.account_id=p_account AND h.ack_state='pending'
    FOR UPDATE OF h;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.ai_handoff_events SET ack_state=CASE WHEN allowed THEN 'sending' ELSE 'suppressed' END
    WHERE source_id=p_source;
  RETURN coalesce(allowed,false);
END $$;
