-- Additive and opt-in. Only incoming messages marked by the managed webhook
-- participate. The opening customer message is the stable, server-owned ID.
CREATE SCHEMA inbound_intake;
REVOKE ALL ON SCHEMA inbound_intake FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE inbound_intake.links (
  source_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  anchor uuid REFERENCES public.messages(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('start','continue','correction','confirmation','clarify','preamble','file','reply')),
  name_span jsonb,
  answered_by uuid UNIQUE REFERENCES public.messages(id) ON DELETE SET NULL,
  fingerprint text NOT NULL,
  CHECK ((anchor IS NULL) = (kind IN ('clarify','preamble'))),
  CHECK ((kind='start') = (source_id=anchor)),
  CHECK (name_span IS NULL OR kind='continue')
);
CREATE INDEX inbound_project_conversation ON inbound_intake.links(conversation_id,anchor);
ALTER TABLE inbound_intake.links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON inbound_intake.links FROM PUBLIC, anon, authenticated, service_role;

-- Delivery/read receipts can change. The actual words and their target cannot.
CREATE FUNCTION inbound_intake.fingerprint(m public.messages) RETURNS text
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(m.conversation_id,m.id,m.message_id,
    extract(epoch FROM m.created_at),m.sender_type,m.ai_generated,m.content_type,
    m.content_text,m.inbound_reference,m.reply_to_message_id)::text,'UTF8')),'hex')
$$;

CREATE FUNCTION inbound_intake.quoted(m public.messages) RETURNS uuid
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT l.anchor FROM public.messages p JOIN inbound_intake.links l
    ON l.source_id=p.id AND l.conversation_id=p.conversation_id
  WHERE p.conversation_id=m.conversation_id AND (p.created_at,p.id)<(m.created_at,m.id)
    AND p.status IN ('sent','delivered','read') AND l.fingerprint=inbound_intake.fingerprint(p)
    AND (m.reply_to_message_id IS NULL OR p.id=m.reply_to_message_id)
    AND (m.inbound_reference->>'reply_hash' IS NULL
      OR encode(sha256(convert_to(p.message_id,'UTF8')),'hex')=m.inbound_reference->>'reply_hash')
    AND (m.reply_to_message_id IS NOT NULL OR m.inbound_reference->>'reply_hash' IS NOT NULL)
$$;

-- Bind the model response to exactly the unanswered suffix it saw. A newer
-- message, staff takeover, changed quote or duplicate delivery cancels it.
CREATE FUNCTION inbound_intake.capture(
  a uuid,c uuid,p uuid,inbound text,lim integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE
  history jsonb := public.inbound_turn_context(a,c,p,inbound,lim);
  active uuid;
  pending uuid;
  turns jsonb := '[]';
  m public.messages;
  item jsonb;
  target uuid;
  state jsonb;
BEGIN
  IF history IS NULL OR history->-1->>'message_id' IS DISTINCT FROM inbound THEN RETURN NULL; END IF;
  SELECT l.anchor INTO active FROM inbound_intake.links l JOIN public.messages s ON s.id=l.source_id
    WHERE l.conversation_id=c AND s.conversation_id=c AND l.kind='start'
      AND l.fingerprint=inbound_intake.fingerprint(s) AND s.status IN ('sent','delivered','read')
      AND EXISTS (SELECT FROM inbound_intake.links t JOIN public.messages r ON r.id=t.source_id
        WHERE t.anchor=l.anchor AND t.conversation_id=c AND r.sender_type='customer'
          AND r.created_at>statement_timestamp()-interval '24 hours')
    ORDER BY s.created_at DESC,s.id DESC LIMIT 1;

  FOR item IN SELECT value FROM jsonb_array_elements(history) WITH ORDINALITY ORDER BY ordinality DESC LOOP
    EXIT WHEN item->>'sender_type'<>'customer';
    SELECT * INTO m FROM public.messages WHERE conversation_id=c AND message_id=item->>'message_id'
      AND sender_type='customer' AND NOT ai_generated AND inbound_reply_claimed_at IS NULL
      AND status IN ('sent','delivered','read') AND inbound_reference->>'project_version'='1'
      AND inbound_reference->>'kind' IN ('text','image','document')
      AND created_at>statement_timestamp()-interval '24 hours';
    EXIT WHEN NOT FOUND OR EXISTS (SELECT FROM inbound_intake.links l WHERE l.source_id=m.id)
      OR EXISTS (SELECT FROM public.ai_handoff_events h WHERE h.source_id=m.id);
    target := inbound_intake.quoted(m);
    turns := jsonb_build_array(jsonb_build_object('id',m.id,'target',target,
      'quote',CASE WHEN m.reply_to_message_id IS NULL AND m.inbound_reference->>'reply_hash' IS NULL THEN 'none'
        WHEN target IS NULL THEN 'unresolved' WHEN target=active THEN 'active' ELSE 'older' END,
      'fingerprint',inbound_intake.fingerprint(m))) || turns;
  END LOOP;
  IF jsonb_array_length(turns)=0 THEN RETURN NULL; END IF;
  -- Only the immediately preceding, still-unassigned question is eligible.
  -- The prompt must have included both the request and our clarification.
  IF jsonb_array_length(history)>=jsonb_array_length(turns)+2
      AND history->(jsonb_array_length(history)-jsonb_array_length(turns)-1)->>'sender_type'='bot' THEN
    SELECT m0.id INTO pending FROM public.messages m0
      JOIN inbound_intake.links l ON l.source_id=m0.id AND l.conversation_id=c
      WHERE m0.conversation_id=c AND m0.message_id=history->(jsonb_array_length(history)-jsonb_array_length(turns)-2)->>'message_id'
        AND l.kind='clarify' AND m0.reply_to_message_id IS NULL AND m0.inbound_reference->>'reply_hash' IS NULL
        AND EXISTS (SELECT FROM public.messages q WHERE q.id=l.answered_by AND q.conversation_id=c
          AND q.sender_type='bot' AND q.ai_generated
          AND q.message_id=history->(jsonb_array_length(history)-jsonb_array_length(turns)-1)->>'message_id')
        AND m0.created_at>statement_timestamp()-interval '24 hours' AND l.fingerprint=inbound_intake.fingerprint(m0);
  END IF;
  -- Keep only this job's earlier exchange, the pending question and the
  -- unclaimed suffix. A quote can focus one reply on an older job.
  target := coalesce((turns->-1->>'target')::uuid,active);
  SELECT jsonb_agg(h.entry ORDER BY h.n) INTO history
    FROM jsonb_array_elements(history) WITH ORDINALITY h(entry,n)
    WHERE h.n>jsonb_array_length(history)-jsonb_array_length(turns)-CASE WHEN pending IS NULL THEN 0 ELSE 2 END
      OR EXISTS (
        SELECT FROM public.messages r JOIN inbound_intake.links l ON l.source_id=r.id
        WHERE r.conversation_id=c AND l.conversation_id=c AND l.anchor=target
          AND r.message_id=h.entry->>'message_id' AND l.fingerprint=inbound_intake.fingerprint(r)
      )
      -- A managed handoff records its acknowledgement on the event, not as
      -- an ordinary project reply. Keep it with its question after Resume AI.
      OR EXISTS (
        SELECT FROM public.ai_handoff_events e
          JOIN public.messages ack ON ack.id=e.ack_message_id AND ack.conversation_id=c
          JOIN inbound_intake.links l ON l.source_id=e.source_id AND l.conversation_id=c
          JOIN public.messages r ON r.id=l.source_id AND r.conversation_id=c
        WHERE (e.account_id,e.conversation_id,e.contact_id)=(a,c,p) AND e.ack_state='sent'
          AND ack.message_id=h.entry->>'message_id' AND ack.sender_type='bot' AND ack.ai_generated
          AND ack.status IN ('sent','delivered','read')
          AND l.anchor=target AND l.fingerprint=inbound_intake.fingerprint(r)
      );
  state := jsonb_build_object('history',history,'turns',turns,'anchor',active,'pending',pending);
  RETURN state || jsonb_build_object('revision',encode(sha256(convert_to(state::text,'UTF8')),'hex'));
END $$;

CREATE FUNCTION public.inbound_project_context(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text,p_limit int
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('history',state->'history','revision',state->'revision',
    'active',state->>'anchor' IS NOT NULL,'clarifying',state->>'pending' IS NOT NULL,
    'quotes',(SELECT jsonb_agg(item->'quote' ORDER BY n)
      FROM jsonb_array_elements(state->'turns') WITH ORDINALITY t(item,n)))
  FROM inbound_intake.capture(p_account,p_conversation,p_contact,p_inbound,p_limit) state
  WHERE state IS NOT NULL
$$;

-- A silent upload consumes no reply. Only use an explicit local quote or an
-- immediately preceding linked customer exchange. A handoff blocks guessing.
CREATE FUNCTION inbound_intake.follow(m public.messages) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  target uuid;
BEGIN
  IF m.inbound_reference->>'project_version' IS DISTINCT FROM '1'
      OR m.inbound_reference->>'silent' IS DISTINCT FROM 'true'
      OR m.inbound_reference->>'kind' NOT IN ('image','document','text')
      OR NOT EXISTS (SELECT FROM public.conversations c WHERE c.id=m.conversation_id
        AND c.status<>'closed' AND NOT c.ai_autoreply_disabled AND c.assigned_agent_id IS NULL) THEN RETURN; END IF;
  IF m.reply_to_message_id IS NOT NULL OR m.inbound_reference->>'reply_hash' IS NOT NULL THEN
    target := inbound_intake.quoted(m);
  ELSE
    SELECT CASE WHEN p.sender_type='customer' THEN l.anchor END INTO target FROM public.messages p
      LEFT JOIN inbound_intake.links l ON l.source_id=p.id AND l.conversation_id=m.conversation_id
        AND l.fingerprint=inbound_intake.fingerprint(p)
      WHERE p.conversation_id=m.conversation_id AND (p.created_at,p.id)<(m.created_at,m.id)
        AND p.created_at>=m.created_at-interval '24 hours' AND p.status IN ('sent','delivered','read')
        AND NOT (p.sender_type='bot' AND p.ai_generated)
        AND NOT coalesce((p.inbound_reference->>'silent')::boolean,false)
      ORDER BY p.created_at DESC,p.id DESC LIMIT 1;
    -- Recency alone cannot choose between projects. An explicit reply above
    -- can still attach a file to either job, including the older one.
    IF EXISTS (SELECT FROM inbound_intake.links l
        JOIN public.messages r ON r.id=l.source_id WHERE l.conversation_id=m.conversation_id
        AND l.kind='start' AND l.anchor<>target
        AND (r.created_at,r.id)<(m.created_at,m.id)) THEN RETURN; END IF;
  END IF;
  IF target IS NOT NULL THEN
    INSERT INTO inbound_intake.links(source_id,conversation_id,anchor,kind,fingerprint)
      VALUES(m.id,m.conversation_id,target,'file',
        inbound_intake.fingerprint(m)) ON CONFLICT (source_id) DO NOTHING;
  END IF;
END $$;

CREATE FUNCTION inbound_intake.follow_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM inbound_intake.follow(NEW);
  RETURN NEW;
END $$;

CREATE TRIGGER inbound_project_follow AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.sender_type='customer' AND NEW.inbound_reference->>'project_version'='1'
        AND NEW.inbound_reference->>'silent'='true')
  EXECUTE FUNCTION inbound_intake.follow_insert();

-- Meta has already accepted the reply. Record its exact source, even when
-- another inbound arrived in the meantime. Never infer from arrival order.
CREATE FUNCTION public.record_project_reply(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text,p_outbound text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  reply public.messages;
  target uuid;
BEGIN
  SELECT * INTO reply FROM public.messages WHERE conversation_id=p_conversation AND message_id=p_outbound
    AND sender_type='bot' AND ai_generated AND status IN ('sent','delivered','read');
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE inbound_intake.links l SET answered_by=reply.id
    FROM public.messages m JOIN public.conversations c ON c.id=m.conversation_id
    WHERE (c.account_id,c.id,c.contact_id)=(p_account,p_conversation,p_contact)
      AND l.conversation_id=c.id AND m.message_id=p_inbound AND l.source_id=m.id
      AND m.sender_type='customer' AND NOT m.ai_generated AND m.inbound_reply_claimed_at IS NOT NULL
      AND l.fingerprint=inbound_intake.fingerprint(m) AND (l.answered_by IS NULL OR l.answered_by=reply.id)
      AND (m.created_at,m.id)<(reply.created_at,reply.id) RETURNING l.anchor INTO target;
  IF NOT FOUND THEN RETURN false; END IF;
  IF target IS NOT NULL THEN
    INSERT INTO inbound_intake.links(source_id,conversation_id,anchor,kind,fingerprint)
      VALUES(reply.id,p_conversation,target,'reply',inbound_intake.fingerprint(reply))
      ON CONFLICT (source_id) DO NOTHING;
    RETURN EXISTS (SELECT FROM inbound_intake.links l WHERE l.source_id=reply.id AND l.anchor=target
      AND l.kind='reply' AND l.fingerprint=inbound_intake.fingerprint(reply));
  END IF;
  RETURN true;
END $$;

-- Run under the same conversation lock as the existing cap or handoff RPC.
-- An invalid result rolls back the claim as well as every proposed link.
CREATE FUNCTION inbound_intake.record_turn(c uuid,state jsonb,decisions jsonb) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  active uuid := (state->>'anchor')::uuid;
  target uuid;
  t jsonb;
  d jsonb;
  i integer := 0;
  k text;
  m public.messages;
  first_at timestamptz;
  question uuid;
  span jsonb;
BEGIN
  IF jsonb_typeof(decisions) IS DISTINCT FROM 'array' OR jsonb_array_length(decisions) NOT BETWEEN 1 AND 12
     OR jsonb_array_length(decisions)<>jsonb_array_length(state->'turns') THEN
    RAISE EXCEPTION 'Invalid sales decisions';
  END IF;
  FOR t IN SELECT value FROM jsonb_array_elements(state->'turns') LOOP
    d := decisions->i;
    i := i + 1;
    IF jsonb_typeof(d) IS DISTINCT FROM 'object' OR d-ARRAY['action','nameStart','nameLength','resolve']<>'{}'::jsonb
      OR d->>'action' IS NULL OR d->>'action' NOT IN
        ('new_project','continue_project','correction','confirmation','clarify','greeting') THEN
      RAISE EXCEPTION 'Invalid project action';
    END IF;
    SELECT * INTO STRICT m FROM public.messages WHERE id=(t->>'id')::uuid AND conversation_id=c
      AND sender_type='customer' AND NOT ai_generated AND status IN ('sent','delivered','read')
      AND inbound_intake.fingerprint(messages)=t->>'fingerprint' FOR SHARE;
    first_at := coalesce(first_at,m.created_at);
    k := CASE d->>'action' WHEN 'new_project' THEN 'start' WHEN 'continue_project' THEN 'continue'
      WHEN 'greeting' THEN 'preamble' ELSE d->>'action' END;
    target := coalesce((t->>'target')::uuid,active);
    IF d->'resolve'='true'::jsonb AND i=1 AND state->>'pending' IS NOT NULL AND t->>'quote'='none'
        AND (k='start' OR (k='continue' AND active IS NOT NULL)) THEN
      -- An answered clarification may bind a provisional request exactly once.
      -- Never move an already assigned message to a different job.
      IF k='start' THEN active := (state->>'pending')::uuid; END IF;
      UPDATE inbound_intake.links l SET anchor=active,kind=k
        FROM public.messages r WHERE l.source_id=(state->>'pending')::uuid AND l.conversation_id=c
          AND l.kind='clarify' AND l.anchor IS NULL AND l.source_id=r.id
          AND l.fingerprint=inbound_intake.fingerprint(r) RETURNING r.created_at INTO first_at;
      IF NOT FOUND THEN RAISE EXCEPTION 'Stale clarification'; END IF;
      target := active;
      k := 'continue';
    ELSIF t->>'quote'='unresolved' OR (k='start' AND t->>'quote'<>'none')
        OR (state->>'pending' IS NOT NULL AND i=1 AND t->>'quote'='none'
          AND k IN ('continue','confirmation','correction')) THEN
      -- An undecided answer cannot quietly update the previously active job.
      k := 'clarify';
    ELSIF k='start' THEN
      target := m.id;
      active := m.id;
    ELSIF target IS NULL AND k<>'preamble' THEN
      k := 'clarify';
    END IF;
    IF k IN ('preamble','clarify') THEN target := NULL; END IF;

    span := NULL;
    IF k='continue' AND (d->>'nameStart')::int BETWEEN 0 AND 4096 AND (d->>'nameLength')::int BETWEEN 1 AND 100 THEN
      SELECT q.id INTO question FROM public.messages q
        WHERE q.conversation_id=c AND (q.created_at,q.id)<(m.created_at,m.id)
          AND q.status IN ('sent','delivered','read') AND NOT coalesce((q.inbound_reference->>'silent')::boolean,false)
        ORDER BY q.created_at DESC,q.id DESC LIMIT 1;
      IF EXISTS (SELECT FROM inbound_intake.links WHERE source_id=question AND anchor=target AND kind='reply') THEN
        span := jsonb_build_object('question',question,'start',(d->>'nameStart')::int,'length',(d->>'nameLength')::int);
      END IF;
    END IF;
    INSERT INTO inbound_intake.links(source_id,conversation_id,anchor,kind,name_span,fingerprint)
      VALUES(m.id,c,target,k,span,t->>'fingerprint');
  END LOOP;

  -- A photo can arrive while a text response is being generated.
  FOR m IN SELECT * FROM public.messages f WHERE f.conversation_id=c AND f.sender_type='customer'
      AND f.created_at>=first_at AND f.inbound_reference->>'silent'='true'
      AND NOT EXISTS (SELECT FROM inbound_intake.links WHERE source_id=f.id) LOOP
    PERFORM inbound_intake.follow(m);
  END LOOP;
END $$;

CREATE FUNCTION inbound_intake.lock_turn(
  a uuid,c uuid,p uuid,inbound text,lim int,expected text
) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE state jsonb;
BEGIN
  PERFORM 1 FROM public.conversations WHERE (account_id,id,contact_id)=(a,c,p) FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  state := inbound_intake.capture(a,c,p,inbound,lim);
  IF expected IS NULL OR state->>'revision' IS DISTINCT FROM expected THEN RETURN NULL; END IF;
  RETURN state;
END $$;

CREATE FUNCTION public.claim_project_reply(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text,p_limit int,p_revision text,p_decisions jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  state jsonb := inbound_intake.lock_turn(p_account,p_conversation,p_contact,p_inbound,p_limit,p_revision);
BEGIN
  IF state IS NULL OR NOT public.claim_inbound_turn(p_account,p_conversation,p_contact,p_inbound) THEN RETURN false; END IF;
  PERFORM inbound_intake.record_turn(p_conversation,state,p_decisions);
  RETURN true;
END $$;

CREATE FUNCTION public.route_project_handoff(
  p_account uuid,p_conversation uuid,p_contact uuid,p_inbound text,p_limit int,p_revision text,p_decisions jsonb,
  p_reason text,p_summary text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  state jsonb := inbound_intake.lock_turn(p_account,p_conversation,p_contact,p_inbound,p_limit,p_revision);
  result jsonb;
BEGIN
  IF state IS NULL THEN RETURN NULL; END IF;
  result := public.route_ai_handoff(p_account,p_conversation,p_contact,p_inbound,p_reason,p_summary);
  IF result IS NOT NULL THEN PERFORM inbound_intake.record_turn(p_conversation,state,p_decisions); END IF;
  RETURN result;
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA inbound_intake FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.inbound_project_context(uuid,uuid,uuid,text,int),
  public.record_project_reply(uuid,uuid,uuid,text,text),
  public.claim_project_reply(uuid,uuid,uuid,text,int,text,jsonb),
  public.route_project_handoff(uuid,uuid,uuid,text,int,text,jsonb,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbound_project_context(uuid,uuid,uuid,text,int),
  public.record_project_reply(uuid,uuid,uuid,text,text),
  public.claim_project_reply(uuid,uuid,uuid,text,int,text,jsonb),
  public.route_project_handoff(uuid,uuid,uuid,text,int,text,jsonb,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
