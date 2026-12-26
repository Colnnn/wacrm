-- Keep the existing trigger, grants and saved links. Only new decisions use
-- the paired sales reply as evidence for a batch of unquoted uploads.
CREATE OR REPLACE FUNCTION inbound_intake.follow(m public.messages) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  target uuid;
  paired_reply uuid;
  recent_reply uuid;
BEGIN
  IF m.inbound_reference->>'project_version' IS DISTINCT FROM '1'
      OR m.inbound_reference->>'silent' IS DISTINCT FROM 'true'
      OR m.inbound_reference->>'kind' NOT IN ('image','document','text')
      OR NOT EXISTS (SELECT FROM public.conversations c WHERE c.id=m.conversation_id
        AND c.status<>'closed' AND NOT c.ai_autoreply_disabled AND c.assigned_agent_id IS NULL) THEN RETURN; END IF;
  IF m.reply_to_message_id IS NOT NULL OR m.inbound_reference->>'reply_hash' IS NOT NULL THEN
    target := inbound_intake.quoted(m);
  ELSE
    -- An unquoted sales turn follows the active job. A quote can focus one
    -- answer on an older job without switching the active job.
    SELECT CASE WHEN p.sender_type='customer' THEN l.anchor END,
           CASE WHEN p.reply_to_message_id IS NULL AND p.inbound_reference->>'reply_hash' IS NULL
             THEN l.answered_by END
      INTO target,paired_reply FROM public.messages p
      LEFT JOIN inbound_intake.links l ON l.source_id=p.id AND l.conversation_id=m.conversation_id
        AND l.fingerprint=inbound_intake.fingerprint(p)
      WHERE p.conversation_id=m.conversation_id AND (p.created_at,p.id)<(m.created_at,m.id)
        AND p.created_at>=m.created_at-interval '24 hours' AND p.status IN ('sent','delivered','read')
        AND NOT (p.sender_type='bot' AND p.ai_generated)
        AND NOT coalesce((p.inbound_reference->>'silent')::boolean,false)
      ORDER BY p.created_at DESC,p.id DESC LIMIT 1;
    IF target IS NULL THEN RETURN; END IF;

    IF EXISTS (SELECT FROM inbound_intake.links l
        JOIN public.messages r ON r.id=l.source_id WHERE l.conversation_id=m.conversation_id
        AND l.kind='start' AND l.anchor<>target
        AND (r.created_at,r.id)<(m.created_at,m.id)) THEN
      IF paired_reply IS NULL OR m.inbound_reference->>'kind' NOT IN ('image','document') THEN RETURN; END IF;

      -- Skip only other plain files in the same batch. A quoted file, staff
      -- message or unrelated bot reply must break the chain.
      SELECT b.id INTO recent_reply FROM (
        SELECT x.* FROM public.messages x
          WHERE x.conversation_id=m.conversation_id AND (x.created_at,x.id)<(m.created_at,m.id)
            AND x.created_at>=m.created_at-interval '30 minutes' AND x.status<>'failed'
            AND NOT coalesce(
              x.inbound_reference @> '{"project_version":1,"silent":true}'
              AND x.inbound_reference->>'kind' IN ('image','document')
              AND x.reply_to_message_id IS NULL AND x.inbound_reference->>'reply_hash' IS NULL,false)
          ORDER BY x.created_at DESC,x.id DESC LIMIT 1
      ) b JOIN inbound_intake.links l ON l.source_id=b.id AND l.conversation_id=b.conversation_id
        WHERE b.sender_type='bot' AND b.ai_generated AND b.status IN ('sent','delivered','read')
          AND l.kind='reply' AND l.anchor=target AND l.fingerprint=inbound_intake.fingerprint(b);
      IF recent_reply IS DISTINCT FROM paired_reply THEN RETURN; END IF;
    END IF;
  END IF;
  IF target IS NOT NULL THEN
    INSERT INTO inbound_intake.links(source_id,conversation_id,anchor,kind,fingerprint)
      VALUES(m.id,m.conversation_id,target,'file',
        inbound_intake.fingerprint(m)) ON CONFLICT (source_id) DO NOTHING;
  END IF;
END $$;
