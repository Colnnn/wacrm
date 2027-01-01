-- The wait is configurable per account. The ceiling is always 10 seconds.
ALTER TABLE public.ai_configs ADD COLUMN auto_reply_wait_seconds smallint NOT NULL DEFAULT 5
  CHECK (auto_reply_wait_seconds BETWEEN 1 AND 10);

-- One short-lived row per conversation, shared by concurrent webhook hosts.
-- Keep the existing messages as the source of truth for text and ordering.
CREATE TABLE inbound_intake.reply_waits (
  conversation_id uuid PRIMARY KEY REFERENCES public.conversations(id) ON DELETE CASCADE,
  newest_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  CHECK (due_at BETWEEN started_at AND started_at + interval '10 seconds')
);
ALTER TABLE inbound_intake.reply_waits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON inbound_intake.reply_waits FROM PUBLIC,anon,authenticated,service_role;

-- Register on arrival, then wake after the specified delay. Only the newest
-- eligible caller may take the batch. No lock is held while waiting or
-- calling the model. The normal revision and ownership checks still apply.
CREATE FUNCTION public.project_reply_window(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text,p_limit int,p_wake boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  i public.messages;
  w inbound_intake.reply_waits;
  seconds int;
  ts timestamptz;
BEGIN
  SELECT CASE WHEN c.status<>'closed' AND c.assigned_agent_id IS NULL AND NOT c.ai_autoreply_disabled
                  AND cfg.is_active AND cfg.auto_reply_enabled THEN cfg.auto_reply_wait_seconds END
    INTO seconds
    FROM public.conversations c LEFT JOIN public.ai_configs cfg ON cfg.account_id=c.account_id
    WHERE (c.account_id,c.id,c.contact_id)=(p_account,p_conversation,p_contact)
    FOR UPDATE OF c;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF seconds IS NULL THEN
    DELETE FROM inbound_intake.reply_waits WHERE conversation_id=p_conversation;
    RETURN NULL;
  END IF;
  SELECT * INTO i FROM public.messages m
    WHERE m.conversation_id=p_conversation AND m.message_id=p_inbound
      AND m.sender_type='customer' AND NOT m.ai_generated AND m.inbound_reply_claimed_at IS NULL
      AND m.status IN ('sent','delivered','read') AND m.created_at>clock_timestamp()-interval '24 hours'
      AND m.inbound_reference @> '{"project_version":1,"silent":false}'
      AND m.inbound_reference->>'kind' IN ('text','image','document')
      AND NOT EXISTS (SELECT FROM inbound_intake.links l WHERE l.source_id=m.id)
      AND NOT EXISTS (SELECT FROM public.ai_handoff_events h WHERE h.source_id=m.id);
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO w FROM inbound_intake.reply_waits WHERE conversation_id=p_conversation;
  ts := clock_timestamp();
  IF p_wake THEN
    IF w.newest_id IS DISTINCT FROM i.id THEN RETURN NULL; END IF;
  ELSE
    -- A lost webhook process cannot hold a future enquiry open indefinitely.
    IF w.newest_id IS NULL OR ts>w.due_at+interval '10 seconds' THEN
      w.started_at := ts;
      w.newest_id := i.id;
    ELSIF w.newest_id=i.id THEN
      RETURN NULL;
    ELSIF EXISTS (SELECT FROM public.messages m WHERE m.id=w.newest_id
        AND (m.created_at,m.id)<(i.created_at,i.id)) THEN
      w.newest_id := i.id;
    END IF;
    w.due_at := least(ts+make_interval(secs=>seconds),w.started_at+interval '10 seconds');
    INSERT INTO inbound_intake.reply_waits(conversation_id,newest_id,started_at,due_at)
      VALUES(p_conversation,w.newest_id,w.started_at,w.due_at)
      ON CONFLICT (conversation_id) DO UPDATE SET newest_id=EXCLUDED.newest_id,
        started_at=EXCLUDED.started_at,due_at=EXCLUDED.due_at;
    IF w.newest_id<>i.id THEN RETURN NULL; END IF;
  END IF;

  IF ts<w.due_at THEN
    RETURN jsonb_build_object('wait_ms',ceil(extract(epoch FROM (w.due_at-ts))*1000)::int);
  END IF;
  DELETE FROM inbound_intake.reply_waits WHERE conversation_id=p_conversation;
  RETURN public.inbound_project_context(p_account,p_conversation,p_contact,p_inbound,p_limit);
END $$;
REVOKE ALL ON FUNCTION public.project_reply_window(uuid,uuid,uuid,text,int,boolean)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.project_reply_window(uuid,uuid,uuid,text,int,boolean) TO service_role;
NOTIFY pgrst, 'reload schema';
