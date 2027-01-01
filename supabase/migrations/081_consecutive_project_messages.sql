-- When a second message crosses a send, the paired reply belongs to an
-- earlier customer message. Ignore ONLY that reply for project decisions.
-- Bound recovery by the server-side claim time, not the customer's clock.
CREATE FUNCTION inbound_intake.crossed_reply(i public.messages)
RETURNS uuid LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT b.id
    FROM public.messages a JOIN inbound_intake.links l ON l.source_id=a.id
    JOIN public.messages b ON b.id=l.answered_by
    WHERE i.inbound_reference @> '{"project_version":1,"silent":false}'
      AND a.conversation_id=i.conversation_id AND l.conversation_id=i.conversation_id
      AND b.conversation_id=i.conversation_id AND a.sender_type='customer'
      AND a.inbound_reply_claimed_at>statement_timestamp()-interval '90 seconds'
      AND (a.created_at,a.id)<(i.created_at,i.id) AND a.status IN ('sent','delivered','read')
      AND l.fingerprint=inbound_intake.fingerprint(a)
      AND b.sender_type='bot' AND b.ai_generated AND b.status IN ('sent','delivered','read')
      AND (l.anchor IS NULL OR EXISTS (
        SELECT FROM inbound_intake.links r WHERE r.source_id=b.id AND r.conversation_id=i.conversation_id
          AND r.kind='reply' AND r.anchor=l.anchor AND r.fingerprint=inbound_intake.fingerprint(b)))
      -- A real, unanswered customer turn between the pair. It may be i
      -- itself, or part of the next still-open batch following the reply.
      AND EXISTS (
        SELECT FROM public.messages u WHERE u.conversation_id=i.conversation_id
          AND u.sender_type='customer' AND NOT u.ai_generated AND u.inbound_reply_claimed_at IS NULL
          AND u.inbound_reference @> '{"project_version":1,"silent":false}'
          AND u.inbound_reference->>'kind' IN ('text','image','document')
          AND u.status IN ('sent','delivered','read') AND (a.created_at,a.id)<(u.created_at,u.id)
          AND u.created_at BETWEEN b.created_at-interval '30 seconds' AND b.created_at
          AND NOT EXISTS (SELECT FROM inbound_intake.links WHERE source_id=u.id)
          AND NOT EXISTS (SELECT FROM public.ai_handoff_events WHERE source_id=u.id))
      -- Don't cross a staff/automation response, another claim or a newer
      -- customer turn. Only silent customer uploads can trail the trigger.
      AND NOT EXISTS (
        SELECT FROM public.messages n WHERE n.conversation_id=i.conversation_id
          AND n.id<>b.id AND n.status<>'failed' AND (n.created_at,n.id)>(a.created_at,a.id)
          AND (n.sender_type<>'customer' OR n.inbound_reply_claimed_at IS NOT NULL
            OR ((n.created_at,n.id)>(i.created_at,i.id)
              AND NOT coalesce((n.inbound_reference->>'silent')::boolean,false))))
$$;
REVOKE ALL ON FUNCTION inbound_intake.crossed_reply(public.messages) FROM PUBLIC,anon,authenticated,service_role;

-- Same permissions and eligibility as 073. The exception is read-only.
-- The send, handoff and acknowledgement functions still require the
-- original inbound_turn_current check, even for a verified overlap.
CREATE OR REPLACE FUNCTION public.inbound_turn_context(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text,p_limit int
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH candidate AS MATERIALIZED (
    SELECT i AS msg, CASE WHEN i.inbound_reference->>'project_version'='1'
      THEN inbound_intake.crossed_reply(i) END AS crossed
    FROM public.messages i JOIN public.conversations c ON i.conversation_id=c.id
    WHERE (c.account_id,c.id,c.contact_id)=(p_account,p_conversation,p_contact)
      AND c.status<>'closed' AND c.assigned_agent_id IS NULL AND NOT c.ai_autoreply_disabled
      AND i.message_id=p_inbound AND i.sender_type='customer' AND NOT i.ai_generated
      AND i.inbound_reference->>'kind' IN ('text','image','document')
      AND i.status IN ('sent','delivered','read') AND i.inbound_reply_claimed_at IS NULL
      AND i.created_at>clock_timestamp()-interval '24 hours'
  ), history AS (
    SELECT m.id,m.message_id,m.sender_type,m.created_at,
      CASE WHEN m.content_type='text' THEN m.content_text ELSE m.inbound_reference->>'caption' END AS content
    FROM candidate t JOIN public.messages m ON m.conversation_id=(t.msg).conversation_id
    WHERE (t.crossed IS NOT NULL OR public.inbound_turn_current(t.msg))
      AND m.id IS DISTINCT FROM t.crossed AND m.status<>'failed'
      AND (m.content_type='text' OR (m.sender_type='customer'
        AND m.inbound_reference->>'kind' IN ('image','document')))
      AND NOT coalesce((m.inbound_reference->>'silent')::boolean,false)
    ORDER BY m.created_at DESC,m.id DESC LIMIT least(100,greatest(1,p_limit))
  )
  SELECT jsonb_agg(jsonb_build_object('message_id',message_id,'sender_type',sender_type,'content',content)
                   ORDER BY created_at,id) FROM history
$$;

CREATE OR REPLACE FUNCTION public.inbound_project_context(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text,p_limit int
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH request AS (
    SELECT i AS msg, EXISTS (
      SELECT FROM inbound_intake.links l JOIN public.messages a ON a.id=l.source_id
      WHERE l.conversation_id=p_conversation AND l.answered_by IS NULL
        AND a.conversation_id=p_conversation AND (a.created_at,a.id)<(i.created_at,i.id)
        AND a.inbound_reply_claimed_at>statement_timestamp()-interval '10 seconds'
    ) AS sending
    FROM public.messages i JOIN public.conversations c ON c.id=i.conversation_id
    WHERE (c.account_id,c.id,c.contact_id)=(p_account,p_conversation,p_contact)
      AND c.status<>'closed' AND c.assigned_agent_id IS NULL AND NOT c.ai_autoreply_disabled
      AND i.message_id=p_inbound AND i.sender_type='customer' AND i.inbound_reply_claimed_at IS NULL
      AND i.inbound_reference->>'project_version'='1'
  )
  SELECT jsonb_build_object('history',state->'history','revision',state->'revision',
    'active',state->>'anchor' IS NOT NULL,'clarifying',state->>'pending' IS NOT NULL,
    'capture_only',NOT public.inbound_turn_current(r.msg),'sending',r.sending,
    'quotes',(SELECT jsonb_agg(item->'quote' ORDER BY n)
      FROM jsonb_array_elements(state->'turns') WITH ORDINALITY t(item,n)))
  FROM request r, inbound_intake.capture(p_account,p_conversation,p_contact,p_inbound,p_limit) state
  WHERE state IS NOT NULL OR r.sending
$$;

-- The bot already spoke. Revalidate under the conversation lock and store
-- just the outstanding decisions. This cannot consume a slot or send.
CREATE FUNCTION public.record_project_overlap(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text,p_limit int,p_revision text,p_decisions jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  state jsonb := inbound_intake.lock_turn(p_account,p_conversation,p_contact,p_inbound,p_limit,p_revision);
BEGIN
  IF state IS NULL OR NOT EXISTS (
    SELECT FROM public.messages i JOIN public.ai_configs cfg ON cfg.account_id=p_account
    WHERE cfg.is_active AND cfg.auto_reply_enabled
      AND i.conversation_id=p_conversation AND i.message_id=p_inbound
      AND NOT public.inbound_turn_current(i)
  ) THEN RETURN false; END IF;
  PERFORM inbound_intake.record_turn(p_conversation,state,p_decisions);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.record_project_overlap(uuid,uuid,uuid,text,int,text,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_project_overlap(uuid,uuid,uuid,text,int,text,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
