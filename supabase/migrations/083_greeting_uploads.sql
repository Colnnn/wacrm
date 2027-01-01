-- An unquoted file may follow a greeting during a single active sales
-- exchange. Keep existing links and the original quoted/multi-project rules.
CREATE OR REPLACE FUNCTION inbound_intake.follow(m public.messages) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  target uuid;
  paired_reply uuid;
  recent_reply uuid;
  prior record;
  crossed_greeting boolean := false;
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
    FOR prior IN
      SELECT p.id,p.created_at,p.sender_type,p.content_type,p.ai_generated,
        p.reply_to_message_id IS NOT NULL OR p.inbound_reference->>'reply_hash' IS NOT NULL AS quoted,
        l.kind,l.anchor,l.answered_by
      FROM public.messages p
      LEFT JOIN inbound_intake.links l ON l.source_id=p.id AND l.conversation_id=m.conversation_id
        AND l.fingerprint=inbound_intake.fingerprint(p)
      WHERE p.conversation_id=m.conversation_id AND (p.created_at,p.id)<(m.created_at,m.id)
        AND p.created_at>=m.created_at-interval '24 hours' AND p.status IN ('sent','delivered','read')
        AND NOT (p.sender_type='bot' AND p.ai_generated)
        AND NOT coalesce((p.inbound_reference->>'silent')::boolean,false)
      ORDER BY p.created_at DESC,p.id DESC
    LOOP
      IF prior.sender_type<>'customer' OR prior.kind IS NULL THEN RETURN; END IF;
      IF prior.kind='preamble' AND NOT prior.quoted AND NOT prior.ai_generated
          AND prior.content_type='text' AND m.inbound_reference->>'kind' IN ('image','document') THEN
        crossed_greeting := true;
        CONTINUE;
      END IF;
      IF crossed_greeting THEN
        -- Never bridge a quoted turn, a pending question, or an older exchange.
        -- Leave paired_reply empty so a second project always requires a quote.
        IF prior.quoted OR prior.kind NOT IN ('start','continue')
            OR prior.created_at<m.created_at-interval '30 minutes' THEN RETURN; END IF;
        IF NOT EXISTS (
          SELECT FROM inbound_intake.links l JOIN public.messages s ON s.id=l.source_id
          WHERE l.source_id=prior.anchor AND l.kind='start' AND l.conversation_id=m.conversation_id
            AND s.conversation_id=m.conversation_id AND s.status IN ('sent','delivered','read')
            AND l.fingerprint=inbound_intake.fingerprint(s)) THEN RETURN; END IF;
        -- The scan normally ignores automated replies and silent uploads.
        -- Across a greeting only accept plain files and answers to this exchange.
        IF EXISTS (
          SELECT FROM public.messages x WHERE x.conversation_id=m.conversation_id
            AND (x.created_at,x.id)>(prior.created_at,prior.id) AND (x.created_at,x.id)<(m.created_at,m.id)
            AND x.status<>'failed' AND (
              x.reply_to_message_id IS NOT NULL OR x.inbound_reference->>'reply_hash' IS NOT NULL
              OR (x.sender_type<>'customer' AND NOT EXISTS (
                SELECT FROM inbound_intake.links l JOIN public.messages q ON q.id=l.source_id
                WHERE x.sender_type='bot' AND x.ai_generated AND l.answered_by=x.id
                  AND l.conversation_id=m.conversation_id AND (l.anchor=prior.anchor OR l.kind='preamble')
                  AND (q.created_at,q.id)>=(prior.created_at,prior.id)
                  AND l.fingerprint=inbound_intake.fingerprint(q)))
              OR (x.inbound_reference->>'silent'='true'
                AND x.inbound_reference->>'kind' NOT IN ('image','document'))
            )) THEN RETURN; END IF;
      ELSIF NOT prior.quoted THEN
        paired_reply := prior.answered_by;
      END IF;
      target := prior.anchor;
      EXIT;
    END LOOP;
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
