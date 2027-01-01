BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'owner-a@ci.test'),
  ('b0000000-0000-4000-8000-000000000002', 'owner-b@ci.test');

DO $$
DECLARE
  v_a UUID;
  v_b UUID;
BEGIN
  SELECT account_id INTO v_a FROM profiles WHERE user_id = 'a0000000-0000-4000-8000-000000000001';
  SELECT account_id INTO v_b FROM profiles WHERE user_id = 'b0000000-0000-4000-8000-000000000002';
  IF v_a IS NULL OR v_b IS NULL THEN
    RAISE EXCEPTION 'signup trigger did not create the two accounts';
  END IF;
  PERFORM set_config('ci.account_a', v_a::text, true);
  PERFORM set_config('ci.account_b', v_b::text, true);

  INSERT INTO contacts (id, user_id, account_id, phone)
  VALUES ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-000000000001', v_a, '15550000001'),
         ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-000000000002', v_b, '15550000002');
  INSERT INTO conversations (id, user_id, account_id, contact_id)
  VALUES ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-000000000001', v_a, 'c0000000-0000-4000-8000-00000000000a');
  INSERT INTO messages (id, conversation_id, sender_type, content_text)
  VALUES ('e0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'customer', 'original');
  INSERT INTO whatsapp_config (user_id, account_id, phone_number_id, access_token)
  VALUES ('a0000000-0000-4000-8000-000000000001', v_a, '100000000000001', 'enc');
  INSERT INTO pipelines (id, user_id, account_id, name)
  VALUES ('f0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-000000000001', v_a, 'A pipeline'),
         ('f0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-000000000002', v_b, 'B pipeline');
  INSERT INTO pipeline_stages (id, pipeline_id, name)
  VALUES ('f1000000-0000-4000-8000-00000000000a', 'f0000000-0000-4000-8000-00000000000a', 'A stage'),
         ('f1000000-0000-4000-8000-00000000000b', 'f0000000-0000-4000-8000-00000000000b', 'B stage');

  ALTER TABLE deals DISABLE TRIGGER deals_enforce_pipeline_account;
  INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, value, status)
  VALUES ('b0000000-0000-4000-8000-000000000002', v_b, 'f0000000-0000-4000-8000-00000000000a',
          'f1000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000b', 'planted', 999999, 'open');
  ALTER TABLE deals ENABLE TRIGGER deals_enforce_pipeline_account;
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_count INTEGER;
  v_pipeline JSONB;
BEGIN
  INSERT INTO messages (conversation_id, sender_type, sender_id, content_text)
  VALUES ('d0000000-0000-4000-8000-00000000000a', 'agent', 'a0000000-0000-4000-8000-000000000001', 'own reply');

  BEGIN
    INSERT INTO messages (conversation_id, sender_type, content_text)
    VALUES ('d0000000-0000-4000-8000-00000000000a', 'customer', 'forged');
    RAISE EXCEPTION 'an agent inserted a customer message';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    INSERT INTO messages (conversation_id, sender_type, sender_id, content_text)
    VALUES ('d0000000-0000-4000-8000-00000000000a', 'agent', 'b0000000-0000-4000-8000-000000000002', 'impersonated');
    RAISE EXCEPTION 'an agent inserted a message as another user';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE messages SET content_text = 'rewritten' WHERE id = 'e0000000-0000-4000-8000-00000000000a';
    RAISE EXCEPTION 'an agent rewrote a customer message';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    DELETE FROM messages WHERE id = 'e0000000-0000-4000-8000-00000000000a';
    RAISE EXCEPTION 'an agent deleted a customer message';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE whatsapp_config SET mirror_inbound_media = true WHERE account_id = current_setting('ci.account_a')::uuid;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'an admin could not change the media retention setting';
  END IF;

  BEGIN
    UPDATE whatsapp_config SET phone_number_id = '100000000000002' WHERE account_id = current_setting('ci.account_a')::uuid;
    RAISE EXCEPTION 'an admin changed phone_number_id without Meta verification';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    INSERT INTO whatsapp_config (user_id, account_id, phone_number_id, access_token)
    VALUES ('a0000000-0000-4000-8000-000000000001', current_setting('ci.account_a')::uuid, '100000000000003', 'x');
    RAISE EXCEPTION 'an admin inserted a whatsapp_config row directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  v_pipeline := public.dashboard_overview(30, 'UTC') -> 'pipeline';
  IF (SELECT (s ->> 'dealCount')::int FROM jsonb_array_elements(v_pipeline -> 'stages') s
      WHERE s ->> 'id' = 'f1000000-0000-4000-8000-00000000000a') <> 0 THEN
    RAISE EXCEPTION 'another account''s deal was counted on this account''s dashboard';
  END IF;
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"b0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

DO $$
BEGIN
  BEGIN
    INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, value, status)
    VALUES ('b0000000-0000-4000-8000-000000000002', current_setting('ci.account_b')::uuid,
            'f0000000-0000-4000-8000-00000000000a', 'f1000000-0000-4000-8000-00000000000a',
            'c0000000-0000-4000-8000-00000000000b', 'cross-tenant', 1, 'open');
    RAISE EXCEPTION 'a deal was created on another account''s pipeline';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, value, status)
  VALUES ('b0000000-0000-4000-8000-000000000002', current_setting('ci.account_b')::uuid,
          'f0000000-0000-4000-8000-00000000000b', 'f1000000-0000-4000-8000-00000000000b',
          'c0000000-0000-4000-8000-00000000000b', 'own deal', 1, 'open');

  BEGIN
    UPDATE deals SET stage_id = 'f1000000-0000-4000-8000-00000000000a', pipeline_id = 'f0000000-0000-4000-8000-00000000000a'
    WHERE title = 'own deal';
    RAISE EXCEPTION 'a deal was moved onto another account''s stage';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  RAISE NOTICE 'tenant write checks passed';
END;
$$;

RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $$
DECLARE
  a uuid := current_setting('ci.account_a')::uuid;
  other_account uuid := current_setting('ci.account_b')::uuid;
  manager uuid := 'a0000000-0000-4000-8000-000000000001';
  thread uuid := 'd0000000-0000-4000-8000-00000000000a';
  person uuid := 'c0000000-0000-4000-8000-00000000000a';
  inbound uuid;
  routed jsonb;
BEGIN
  IF has_table_privilege('authenticated','public.ai_handoff_events','SELECT')
     OR has_table_privilege('anon','public.ai_handoff_events','SELECT') THEN
    RAISE EXCEPTION 'handoff records are backend-only';
  END IF;
  INSERT INTO ai_configs(account_id,provider,model,api_key,is_active,auto_reply_enabled,handoff_agent_id)
    VALUES(a,'openai','synthetic','synthetic',true,true,manager);
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at)
    VALUES(thread,'test-inbound','customer','Human please',clock_timestamp()) RETURNING id INTO inbound;

  IF route_ai_handoff(other_account,thread,person,'test-inbound','assistant','test') IS NOT NULL THEN
    RAISE EXCEPTION 'cross-workspace routing';
  END IF;
  routed := route_ai_handoff(a,thread,person,'test-inbound','assistant','test');
  IF routed IS DISTINCT FROM jsonb_build_object('source_id',inbound,'assigned',true)
     OR route_ai_handoff(a,thread,person,'test-inbound','assistant','test') IS NOT NULL
     OR NOT EXISTS (SELECT FROM conversations WHERE id=thread AND ai_autoreply_disabled AND assigned_agent_id=manager)
     OR (SELECT count(*) FROM notifications WHERE conversation_id=thread AND user_id=manager)<>1 THEN
    RAISE EXCEPTION 'manager route or notification missing or repeated';
  END IF;
  INSERT INTO messages(conversation_id,sender_type,sender_id,content_text,created_at)
    VALUES(thread,'agent',manager,'Answered',clock_timestamp());
  IF claim_ai_handoff_ack(a,thread,inbound) THEN
    RAISE EXCEPTION 'staff response did not suppress the acknowledgement';
  END IF;
  IF claim_ai_handoff_ack(a,thread,inbound)
     OR NOT EXISTS (SELECT FROM ai_handoff_events WHERE source_id=inbound AND ack_state='suppressed') THEN
    RAISE EXCEPTION 'staff response did not suppress repeat acknowledgements';
  END IF;
END;
$$;

DO $$
DECLARE
  a uuid := current_setting('ci.account_a')::uuid;
  b uuid := current_setting('ci.account_b')::uuid;
  c uuid := 'd0000000-0000-4000-8000-00000000000a';
  p uuid := 'c0000000-0000-4000-8000-00000000000a';
  u uuid := 'a0000000-0000-4000-8000-000000000001';
  src uuid;
  ticket uuid := gen_random_uuid();
  history jsonb;
  tied timestamptz;
BEGIN
  UPDATE conversations SET ai_autoreply_disabled=false,assigned_agent_id=NULL WHERE id=c;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,content_text,created_at,inbound_reference)
    VALUES(c,'caption','customer','document','Artwork',clock_timestamp(),
      '{"kind":"document","caption":"Artwork","silent":false}');
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,media_type,media_url,
                       created_at,inbound_reference)
    VALUES(c,'picture','customer','image','image/png','private-file',clock_timestamp(),
      jsonb_build_object('kind','image','silent',true,'sha256',repeat('a',64))) RETURNING id INTO src;
  history := inbound_turn_context(a,c,p,'caption',8);
  IF history->-1->>'content' IS DISTINCT FROM 'Artwork'
    OR inbound_turn_context(a,c,p,'picture',8) IS NOT NULL
    OR inbound_turn_context(b,c,p,'caption',8) IS NOT NULL
    OR NOT claim_inbound_turn(a,c,p,'caption') OR claim_inbound_turn(a,c,p,'caption')
    OR route_ai_handoff(a,c,p,'caption','assistant','Duplicate') IS NOT NULL THEN
    RAISE EXCEPTION 'a bare upload suppressed a caption or consumed a reply';
  END IF;
  INSERT INTO inbound_file_grants(ticket,account_id,conversation_id,contact_id,source_id,expected_sha256,expires_at)
    VALUES(ticket,a,c,p,src,repeat('b',64),clock_timestamp()+interval '30 seconds');
  IF take_inbound_file(a,ticket) IS NOT NULL THEN
    RAISE EXCEPTION 'a grant accepted changed source content';
  END IF;
  ticket := gen_random_uuid();
  INSERT INTO inbound_file_grants(ticket,account_id,conversation_id,contact_id,source_id,expected_sha256,expires_at)
    VALUES(ticket,a,c,p,src,repeat('a',64),clock_timestamp()+interval '30 seconds');
  IF take_inbound_file(b,ticket) IS NOT NULL OR take_inbound_file(a,ticket)->>'path' IS DISTINCT FROM 'private-file'
    OR take_inbound_file(a,ticket) IS NOT NULL THEN
    RAISE EXCEPTION 'a file grant was mis-scoped or reusable';
  END IF;
  PERFORM review_inbound_reference(a,c,p,src,0,'unavailable');
  PERFORM review_inbound_reference(a,c,p,src,0,'unavailable');
  IF (SELECT count(*) FROM notifications WHERE conversation_id=c AND type='reference_review')<>1
    OR EXISTS (SELECT FROM conversations WHERE id=c AND (assigned_agent_id IS NOT NULL OR ai_autoreply_disabled)) THEN
    RAISE EXCEPTION 'a copy failure sent duplicate alerts or changed ownership';
  END IF;
  tied := clock_timestamp();
  INSERT INTO messages(id,conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES('10000000-1000-4000-8000-000000000031',c,'tie-1','customer','Need a sign',tied,'{"kind":"text","silent":false}'),
          ('10000000-1000-4000-8000-000000000032',c,'tie-2','customer','Can quote?',tied,'{"kind":"text","silent":false}'),
          ('10000000-1000-4000-8000-000000000033',c,'tie-3','customer',NULL,tied,'{"kind":"image","silent":true}');
  IF inbound_turn_context(a,c,p,'tie-1',8) IS NOT NULL
    OR inbound_turn_context(a,c,p,'tie-2',8)->-1->>'content' IS DISTINCT FROM 'Can quote?'
    OR NOT claim_inbound_turn(a,c,p,'tie-2') OR claim_inbound_turn(a,c,p,'tie-1') THEN
    RAISE EXCEPTION 'simultaneous text and a silent upload did not yield a single turn';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'ask','customer','Help',clock_timestamp(),'{"kind":"text","silent":false}');
  INSERT INTO messages(conversation_id,sender_type,sender_id,content_text,created_at)
    VALUES(c,'agent',u,'Answered',clock_timestamp());
  IF claim_inbound_turn(a,c,p,'ask') OR inbound_turn_context(a,c,p,'ask',8) IS NOT NULL THEN
    RAISE EXCEPTION 'a human reply did not supersede a pending answer';
  END IF;
END $$;

DO $$
DECLARE
  a uuid := current_setting('ci.account_a')::uuid;
  u uuid := 'a0000000-0000-4000-8000-000000000001';
  c uuid := gen_random_uuid();
  p uuid := gen_random_uuid();
  first_file uuid := gen_random_uuid();
  second_file uuid := gen_random_uuid();
BEGIN
  INSERT INTO contacts(id,user_id,account_id,phone) VALUES(p,u,a,'15550000027');
  INSERT INTO conversations(id,user_id,account_id,contact_id) VALUES(c,u,a,p);
  INSERT INTO messages(id,conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(first_file,c,'first-file','customer','image',clock_timestamp()-interval '7 minutes',
           '{"kind":"image","silent":true}'),
          (second_file,c,'second-file','customer','document',clock_timestamp()-interval '6 minutes',
           '{"kind":"document","silent":true}');
  PERFORM review_inbound_reference(a,c,p,first_file,0,'clarify');
  PERFORM review_inbound_reference(a,c,p,second_file,0,'clarify');
  IF (SELECT count(*) FROM notifications WHERE conversation_id=c AND user_id=u)<>1
    OR (SELECT count(*) FROM inbound_reference_reviews WHERE conversation_id=c)<>2
    OR NOT EXISTS (SELECT FROM conversations WHERE id=c AND ai_autoreply_disabled AND assigned_agent_id=u)
    OR EXISTS (SELECT FROM ai_handoff_events WHERE conversation_id=c) THEN
    RAISE EXCEPTION 'a silent batch needs one manager alert and no outbound acknowledgement';
  END IF;

  c := gen_random_uuid();
  p := gen_random_uuid();
  UPDATE ai_configs SET handoff_agent_id=NULL WHERE account_id=a;
  INSERT INTO contacts(id,user_id,account_id,phone) VALUES(p,u,a,'15550000028');
  INSERT INTO conversations(id,user_id,account_id,contact_id) VALUES(c,u,a,p);
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'no-responder','customer','image',clock_timestamp()-interval '7 minutes',
           '{"kind":"image","silent":true}') RETURNING id INTO first_file;
  PERFORM review_inbound_reference(a,c,p,first_file,0,'clarify');
  IF NOT EXISTS (SELECT FROM notifications WHERE conversation_id=c AND user_id=u AND type='reference_review')
    OR EXISTS (SELECT FROM conversations WHERE id=c AND assigned_agent_id IS NOT NULL)
    OR EXISTS (SELECT FROM ai_handoff_events WHERE conversation_id=c) THEN
    RAISE EXCEPTION 'an unstaffed reference must stay visible without promising a reply';
  END IF;
END $$;
-- Two enquiries in one chat, including a handoff and a quote back to an older photo.
DO $$
DECLARE
  a uuid := current_setting('ci.account_a')::uuid;
  b uuid := current_setting('ci.account_b')::uuid;
  c uuid := 'd0000000-0000-4000-8000-00000000000a';
  p uuid := 'c0000000-0000-4000-8000-00000000000a';
  u uuid := 'a0000000-0000-4000-8000-000000000001';
  meta jsonb := '{"kind":"text","silent":false,"project_version":1}';
  image_meta jsonb := '{"kind":"image","silent":true,"project_version":1}';
  -- Keep synthetic messages ordered even when multiple inserts share a clock tick.
  started_at timestamptz := clock_timestamp();
  first_job uuid;
  second_job uuid;
  photo uuid;
  state jsonb;
  answer jsonb;
  n int;
BEGIN
  UPDATE conversations SET ai_autoreply_disabled=false,assigned_agent_id=NULL,ai_reply_count=0 WHERE id=c;
  UPDATE ai_configs SET auto_reply_max_per_conversation=15,handoff_agent_id=u WHERE account_id=a;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'sales-open','customer','An illuminated logo',started_at,meta) RETURNING id INTO first_job;
  state := inbound_project_context(a,c,p,'sales-open',20);
  IF state IS NULL OR inbound_project_context(b,c,p,'sales-open',20) IS NOT NULL
     OR claim_project_reply(a,c,p,'sales-open',20,'stale','[{"action":"new_project"}]')
     OR claim_project_reply(b,c,p,'sales-open',20,state->>'revision','[{"action":"new_project"}]') THEN
    RAISE EXCEPTION 'project turn not scoped to its account and version';
  END IF;
  BEGIN
    PERFORM claim_project_reply(a,c,p,'sales-open',20,state->>'revision','[{"action":"new_project","anchor":"invalid"}]');
    RAISE EXCEPTION 'unexpected project id accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'Invalid project action' THEN RAISE; END IF;
  END;
  IF NOT claim_project_reply(a,c,p,'sales-open',20,state->>'revision','[{"action":"new_project"}]') THEN
    RAISE EXCEPTION 'valid project claim failed';
  END IF;
  IF claim_project_reply(a,c,p,'sales-open',20,state->>'revision','[{"action":"new_project"}]')
     OR (SELECT ai_reply_count FROM conversations WHERE id=c)<>1 THEN
    RAISE EXCEPTION 'duplicate project reply or partially committed action';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'sales-photo','customer','image',started_at + interval '1 milliseconds',
      '{"kind":"image","silent":true,"project_version":1}') RETURNING id INTO photo;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'sales-time','customer','What is your lead time?',started_at + interval '2 milliseconds',meta);
  state := inbound_project_context(a,c,p,'sales-time',20);
  answer := route_project_handoff(a,c,p,'sales-time',20,state->>'revision',
    '[{"action":"continue_project"}]','assistant','Test');
  IF answer->>'assigned' IS DISTINCT FROM 'true'
     OR (SELECT count(*) FROM inbound_intake.links WHERE anchor=first_job)<>3 THEN
    RAISE EXCEPTION 'lost handoff or attachment association';
  END IF;
  IF claim_ai_handoff_ack(a,c,(answer->>'source_id')::uuid) IS NOT TRUE THEN
    RAISE EXCEPTION 'could not claim the handoff acknowledgement';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,ai_generated,content_text,created_at)
    VALUES(c,'sales-ack','bot',true,'A team member will follow up.',started_at + interval '3 milliseconds');
  IF finish_ai_handoff_ack(a,c,(answer->>'source_id')::uuid,'sales-ack') IS NOT TRUE THEN
    RAISE EXCEPTION 'could not confirm the handoff acknowledgement';
  END IF;
  UPDATE conversations SET ai_autoreply_disabled=false,assigned_agent_id=NULL WHERE id=c;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'sales-question','customer','I need a new one',started_at + interval '4 milliseconds',meta) RETURNING id INTO second_job;
  state := inbound_project_context(a,c,p,'sales-question',20);
  IF state->'history'->-2->>'message_id' IS DISTINCT FROM 'sales-ack' THEN
    RAISE EXCEPTION 'resumed sales history lost the acknowledged handoff';
  END IF;
  IF NOT claim_project_reply(a,c,p,'sales-question',20,state->>'revision','[{"action":"clarify"}]') THEN
    RAISE EXCEPTION 'could not start clarification';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,ai_generated,content_text,created_at)
    VALUES(c,'sales-clarify','bot',true,'Is that another site?',started_at + interval '5 milliseconds');
  IF record_project_reply(b,c,p,'sales-question','sales-clarify')
     OR NOT record_project_reply(a,c,p,'sales-question','sales-clarify') THEN
    RAISE EXCEPTION 'clarification answer must refer to its own inbound and workspace';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'sales-new','customer','A separate location',started_at + interval '6 milliseconds',meta);
  state := inbound_project_context(a,c,p,'sales-new',20);
  IF state->>'clarifying' IS DISTINCT FROM 'true'
     OR NOT claim_project_reply(a,c,p,'sales-new',20,state->>'revision','[{"action":"new_project","resolve":true}]') THEN
    RAISE EXCEPTION 'unconfirmed or missing second project';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference,reply_to_message_id)
    VALUES(c,'sales-fix','customer','Please change that logo',started_at + interval '7 milliseconds',meta,photo);
  state := inbound_project_context(a,c,p,'sales-fix',20);
  IF state->'quotes' IS DISTINCT FROM '["older"]'::jsonb
     OR NOT claim_project_reply(a,c,p,'sales-fix',20,state->>'revision','[{"action":"correction"}]') THEN
    RAISE EXCEPTION 'unresolved quote on an older project';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'sales-next','customer','The second location needs two',started_at + interval '8 milliseconds',meta);
  state := inbound_project_context(a,c,p,'sales-next',20);
  IF state->'history' @> '[{"message_id":"sales-open"}]'::jsonb
     OR state->'history' @> '[{"message_id":"sales-ack"}]'::jsonb
     OR NOT state->'history' @> '[{"message_id":"sales-new"}]'::jsonb
     OR NOT claim_project_reply(a,c,p,'sales-next',20,state->>'revision','[{"action":"continue_project"}]') THEN
    RAISE EXCEPTION 'missing continuation after quoted correction';
  END IF;
  IF (SELECT count(*) FROM inbound_intake.links WHERE anchor=second_job)<>3
    OR (SELECT count(*) FROM inbound_intake.links WHERE anchor=first_job)<>4 THEN
    RAISE EXCEPTION 'a quoted correction changed the active project';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'sales-unquoted','customer','image',started_at + interval '9 milliseconds',
      '{"kind":"image","silent":true,"project_version":1}');
  IF EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id
      WHERE m.message_id='sales-unquoted') THEN
    RAISE EXCEPTION 'a bare photo cannot choose between projects by recency';
  END IF;

  -- The bot answers the current job. A customer sends a batch with no captions
  -- or WhatsApp replies, then sends a separate text. Keep the first job intact.
  INSERT INTO messages(conversation_id,message_id,sender_type,ai_generated,content_text,created_at)
    VALUES(c,'sales-request','bot',true,'Can you share the site photos and artwork?',started_at + interval '1 second');
  IF record_project_reply(a,c,p,'sales-next','sales-request') IS NOT TRUE THEN
    RAISE EXCEPTION 'could not pair the current project exchange';
  END IF;
  SELECT ai_reply_count INTO n FROM conversations WHERE id=c;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'site-east','customer','image',started_at + interval '10 seconds',image_meta),
          (c,'site-west','customer','image',started_at + interval '10 seconds',image_meta),
          (c,'site-front','customer','image',started_at + interval '11 seconds',image_meta),
          (c,'site-art','customer','document',started_at + interval '12 seconds',
            '{"kind":"document","filename":"artwork.pdf","silent":true,"project_version":1}');
  IF (SELECT count(*) FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id
      WHERE m.message_id IN ('site-east','site-west','site-front','site-art')
        AND l.kind='file' AND l.anchor=second_job)<>4
     OR (SELECT count(*) FROM inbound_intake.links WHERE anchor=first_job)<>4
     OR (SELECT ai_reply_count FROM conversations WHERE id=c)<>n THEN
    RAISE EXCEPTION 'a plain file batch did not stay on the confirmed project or consumed a reply';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'site-here','customer','Here',started_at + interval '13 seconds',meta);
  state := inbound_project_context(a,c,p,'site-here',20);
  IF state->'quotes' IS DISTINCT FROM '["none"]'::jsonb
     OR claim_project_reply(a,c,p,'site-here',20,state->>'revision','[{"action":"continue_project"}]') IS NOT TRUE THEN
    RAISE EXCEPTION 'a file batch interfered with the next customer message';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,ai_generated,content_text,created_at)
    VALUES(c,'site-ack','bot',true,'Thanks. What size do you need?',started_at + interval '14 seconds');
  IF record_project_reply(a,c,p,'site-here','site-ack') IS NOT TRUE THEN
    RAISE EXCEPTION 'could not record the reply after the upload';
  END IF;

  UPDATE conversations SET ai_autoreply_disabled=true,assigned_agent_id=u WHERE id=c;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'site-paused','customer','image',started_at + interval '15 seconds',image_meta);
  UPDATE conversations SET ai_autoreply_disabled=false,assigned_agent_id=NULL WHERE id=c;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'site-late','customer','image',started_at + interval '31 minutes',image_meta);
  IF EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id
      WHERE m.message_id IN ('sales-unquoted','site-paused','site-late')) THEN
    RAISE EXCEPTION 'a pending, paused or stale exchange must not claim a file';
  END IF;
  started_at := started_at + interval '31 minutes';

  -- A late bot response still belongs to its original inbound. The quiet
  -- upload following an older quote is left for review, never guessed.
  INSERT INTO messages(conversation_id,message_id,sender_type,ai_generated,content_text,created_at)
    VALUES(c,'sales-delayed','bot',true,'We updated the earlier logo',started_at + interval '10 milliseconds');
  IF NOT record_project_reply(a,c,p,'sales-fix','sales-delayed') THEN
    RAISE EXCEPTION 'late reply registration failed';
  END IF;
  IF NOT EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id
       WHERE m.message_id='sales-delayed' AND l.anchor=first_job AND l.kind='reply') THEN
    RAISE EXCEPTION 'late reply was associated by arrival order';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'sales-quoted','customer','Again on the other job',started_at + interval '11 milliseconds',
      meta || jsonb_build_object('reply_hash',encode(sha256(convert_to('sales-photo','UTF8')),'hex')));
  state := inbound_project_context(a,c,p,'sales-quoted',20);
  IF state->'quotes' IS DISTINCT FROM '["older"]'::jsonb
     OR state->'history' @> '[{"message_id":"sales-new"}]'::jsonb
     OR NOT claim_project_reply(a,c,p,'sales-quoted',20,state->>'revision','[{"action":"correction"}]') THEN
    RAISE EXCEPTION 'a hashed reply reference must stay on the quoted job';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'sales-ambiguous-photo','customer','image',started_at + interval '12 milliseconds',
      '{"kind":"image","silent":true,"project_version":1}');
  IF EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id
      WHERE m.message_id='sales-ambiguous-photo') THEN
    RAISE EXCEPTION 'a bare photo following an older quote needs review';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,ai_generated,content_text,created_at)
    VALUES(c,'older-reply','bot',true,'Thanks for the update',started_at + interval '1 second');
  IF record_project_reply(a,c,p,'sales-quoted','older-reply') IS NOT TRUE THEN
    RAISE EXCEPTION 'missing reply to the quoted older job';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference,reply_to_message_id)
    VALUES(c,'after-older','customer','image',started_at + interval '2 seconds',image_meta,NULL),
          (c,'explicit-older','customer','image',started_at + interval '3 seconds',image_meta,photo);
  IF EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id
      WHERE m.message_id='after-older')
     OR NOT EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id
      WHERE m.message_id='explicit-older' AND l.anchor=first_job AND l.kind='file') THEN
    RAISE EXCEPTION 'an older quote must direct only its own upload';
  END IF;
  started_at := started_at + interval '4 seconds';
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'sales-stale','customer','Check the first site',started_at + interval '13 milliseconds',meta);
  state := inbound_project_context(a,c,p,'sales-stale',20);
  UPDATE conversations SET assigned_agent_id=u WHERE id=c;
  SELECT count(*) INTO n FROM inbound_intake.links;
  IF claim_project_reply(a,c,p,'sales-stale',20,state->>'revision','[{"action":"continue_project"}]')
      OR n<>(SELECT count(*) FROM inbound_intake.links) THEN
    RAISE EXCEPTION 'manager takeover must suppress pending project writes';
  END IF;
END $$;

-- A new detail arrived between a successful claim and the recorded send.
DO $$
DECLARE
  a uuid := current_setting('ci.account_a')::uuid;
  b uuid := current_setting('ci.account_b')::uuid;
  c uuid := 'd0000000-0000-4000-8000-00000000000a';
  p uuid := 'c0000000-0000-4000-8000-00000000000a';
  u uuid := 'a0000000-0000-4000-8000-000000000001';
  meta jsonb := '{"kind":"text","silent":false,"project_version":1}';
  ts timestamptz;
  job uuid;
  state jsonb;
  decision jsonb := '[{"action":"continue_project"}]';
BEGIN
  SELECT coalesce(max(created_at),clock_timestamp()) + interval '1 second' INTO ts
    FROM messages WHERE conversation_id=c;
  UPDATE conversations SET assigned_agent_id=NULL,ai_autoreply_disabled=false,ai_reply_count=0 WHERE id=c;
  INSERT INTO messages(conversation_id,sender_type,sender_id,content_text,created_at)
    VALUES(c,'agent',u,'Previous enquiry completed',ts);
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'start-batch','customer','A separate order',ts+interval '1 second',meta) RETURNING id INTO job;
  state := inbound_project_context(a,c,p,'start-batch',20);
  IF claim_project_reply(a,c,p,'start-batch',20,state->>'revision','[{"action":"new_project"}]') IS NOT TRUE THEN
    RAISE EXCEPTION 'failed to claim opening turn';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'second-detail','customer','For the entrance',ts+interval '2 seconds',meta);
  INSERT INTO messages(conversation_id,message_id,sender_type,ai_generated,content_text,created_at)
    VALUES(c,'first-answer','bot',true,'What colour?',ts+interval '3 seconds');
  IF inbound_project_context(a,c,p,'second-detail',20)->>'sending' IS DISTINCT FROM 'true'
      OR record_project_reply(a,c,p,'start-batch','first-answer') IS NOT TRUE THEN
    RAISE EXCEPTION 'failed to track in-flight reply';
  END IF;
  state := inbound_project_context(a,c,p,'second-detail',20);
  IF state->>'capture_only' IS DISTINCT FROM 'true' OR state->'quotes' IS DISTINCT FROM '["none"]'::jsonb
      OR claim_project_reply(a,c,p,'second-detail',20,state->>'revision',decision)
      OR record_project_overlap(b,c,p,'second-detail',20,state->>'revision',decision)
      OR record_project_overlap(a,c,p,'second-detail',20,'stale',decision) THEN
    RAISE EXCEPTION 'overlap allowed a send, stale revision or wrong tenant';
  END IF;
  UPDATE conversations SET assigned_agent_id=u WHERE id=c;
  IF record_project_overlap(a,c,p,'second-detail',20,state->>'revision',decision) THEN
    RAISE EXCEPTION 'overlap ignored takeover';
  END IF;
  UPDATE conversations SET assigned_agent_id=NULL WHERE id=c;
  IF record_project_overlap(a,c,p,'second-detail',20,state->>'revision',decision) IS NOT TRUE THEN
    RAISE EXCEPTION 'unanswered detail was dropped';
  END IF;
  IF record_project_overlap(a,c,p,'second-detail',20,state->>'revision',decision)
      OR (SELECT ai_reply_count FROM conversations WHERE id=c)<>1
      OR NOT EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id
        WHERE m.message_id='second-detail' AND l.kind='continue' AND l.anchor=job) THEN
    RAISE EXCEPTION 'unexpected link, duplicate decision or extra reply';
  END IF;
END $$;

-- Separate deliveries share a clock. Move only this test window's timestamps
-- so these transaction-level checks never have to sleep.
DO $$
DECLARE
  a uuid := current_setting('ci.account_a')::uuid;
  b uuid := current_setting('ci.account_b')::uuid;
  c uuid := 'd0000000-0000-4000-8000-00000000000a';
  p uuid := 'c0000000-0000-4000-8000-00000000000a';
  meta jsonb := '{"kind":"text","silent":false,"project_version":1}';
  ts timestamptz;
  first_start timestamptz;
  result jsonb;
BEGIN
  SELECT max(created_at)+interval '1 second' INTO ts FROM messages WHERE conversation_id=c;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'wait-one','customer','Another sign',ts,meta);
  IF project_reply_window(b,c,p,'wait-one',20,false) IS NOT NULL
      OR project_reply_window(a,c,p,'wait-one',20,false) IS DISTINCT FROM '{"wait_ms":5000}'::jsonb
      OR project_reply_window(a,c,p,'wait-one',20,false) IS NOT NULL THEN
    RAISE EXCEPTION 'wrong tenant, default wait or replayed delivery';
  END IF;
  UPDATE inbound_intake.reply_waits SET started_at=clock_timestamp()-interval '3 seconds',
    due_at=clock_timestamp()+interval '2 seconds' WHERE conversation_id=c RETURNING started_at INTO first_start;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'wait-two','customer','By the door',ts+interval '1 second',meta);
  IF project_reply_window(a,c,p,'wait-two',20,false) IS DISTINCT FROM '{"wait_ms":5000}'::jsonb
      OR project_reply_window(a,c,p,'wait-one',20,true) IS NOT NULL
      OR (SELECT started_at FROM inbound_intake.reply_waits WHERE conversation_id=c) IS DISTINCT FROM first_start THEN
    RAISE EXCEPTION 'follow-up did not supersede the old timer while retaining the first arrival';
  END IF;
  UPDATE inbound_intake.reply_waits SET started_at=clock_timestamp()-interval '9 seconds',
    due_at=clock_timestamp()+interval '0.5 seconds' WHERE conversation_id=c;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'wait-three','customer','In blue',ts+interval '2 seconds',meta);
  result := project_reply_window(a,c,p,'wait-three',20,false);
  IF coalesce((result->>'wait_ms')::int,0) NOT BETWEEN 1 AND 1000
      OR project_reply_window(a,c,p,'wait-two',20,true) IS NOT NULL
      OR NOT EXISTS (SELECT FROM inbound_intake.reply_waits WHERE conversation_id=c
        AND due_at=started_at+interval '10 seconds') THEN
    RAISE EXCEPTION 'a sustained burst exceeded the deadline';
  END IF;
  UPDATE inbound_intake.reply_waits SET due_at=clock_timestamp() WHERE conversation_id=c;
  result := project_reply_window(a,c,p,'wait-three',20,true);
  IF jsonb_array_length(result->'quotes') IS DISTINCT FROM 3
      OR project_reply_window(a,c,p,'wait-three',20,true) IS NOT NULL
      OR EXISTS (SELECT FROM inbound_intake.reply_waits WHERE conversation_id=c) THEN
    RAISE EXCEPTION 'batch was not released exactly once';
  END IF;
  BEGIN
    UPDATE ai_configs SET auto_reply_wait_seconds=11 WHERE account_id=a;
    RAISE EXCEPTION 'wait exceeded the 10-second maximum';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE ai_configs SET auto_reply_wait_seconds=2 WHERE account_id=a;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'wait-four','customer','This week',ts+interval '3 seconds',meta);
  IF project_reply_window(a,c,p,'wait-four',20,false) IS DISTINCT FROM '{"wait_ms":2000}'::jsonb THEN
    RAISE EXCEPTION 'account wait ignored';
  END IF;
  UPDATE conversations SET ai_autoreply_disabled=true WHERE id=c;
  result := project_reply_window(a,c,p,'wait-four',20,true);
  IF result IS NOT NULL
      OR EXISTS (SELECT FROM inbound_intake.reply_waits WHERE conversation_id=c) THEN
    RAISE EXCEPTION 'expected no reply or residual timer after takeover, got %',result;
  END IF;
END $$;

-- A greeting in the same reply batch must not orphan a customer's uploads.
DO $$
DECLARE
  a uuid := current_setting('ci.account_a')::uuid;
  u uuid := 'a0000000-0000-4000-8000-000000000001';
  c uuid := gen_random_uuid();
  p uuid := gen_random_uuid();
  job uuid;
  ts timestamptz := clock_timestamp()-interval '40 minutes';
  meta jsonb := '{"kind":"text","silent":false,"project_version":1}';
  photo jsonb := '{"kind":"image","silent":true,"project_version":1}';
  state jsonb;
BEGIN
  INSERT INTO contacts(id,user_id,account_id,phone) VALUES(p,u,a,'15550000029');
  INSERT INTO conversations(id,user_id,account_id,contact_id) VALUES(c,u,a,p);
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'batch-start','customer','I need a quote',ts,meta) RETURNING id INTO job;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_text,created_at,inbound_reference)
    VALUES(c,'batch-hello','customer','Good morning',ts+interval '1 second',meta);
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'batch-before','customer','image',ts+interval '2 seconds',photo);
  state := inbound_project_context(a,c,p,'batch-hello',20);
  IF claim_project_reply(a,c,p,'batch-hello',20,state->>'revision',
      '[{"action":"new_project"},{"action":"greeting"}]') IS NOT TRUE THEN
    RAISE EXCEPTION 'could not claim the sales request followed by a greeting';
  END IF;
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'batch-after','customer','image',ts+interval '10 seconds',photo),
          (c,'batch-doc','customer','document',ts+interval '11 seconds',photo || '{"kind":"document"}'),
          (c,'batch-late','customer','image',ts+interval '31 minutes',photo);
  IF (SELECT count(*) FROM inbound_intake.links WHERE anchor=job AND kind='file')<>3
     OR NOT EXISTS (SELECT FROM inbound_intake.links WHERE conversation_id=c AND kind='preamble' AND anchor IS NULL)
     OR EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id WHERE m.message_id='batch-late') THEN
    RAISE EXCEPTION 'only the three uploads from the active exchange should follow the request';
  END IF;
  UPDATE messages SET content_text='Edited' WHERE conversation_id=c AND message_id='batch-hello';
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference)
    VALUES(c,'batch-edited','customer','image',ts+interval '12 seconds',photo);
  IF EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id WHERE m.message_id='batch-edited') THEN
    RAISE EXCEPTION 'a changed greeting cannot be skipped';
  END IF;
  UPDATE messages SET content_text='Good morning' WHERE conversation_id=c AND message_id='batch-hello';
  INSERT INTO messages(conversation_id,message_id,sender_type,ai_generated,content_text,created_at)
    VALUES(c,'batch-unrelated','bot',true,'Another topic',ts+interval '13 seconds');
  INSERT INTO messages(conversation_id,message_id,sender_type,content_type,created_at,inbound_reference,reply_to_message_id)
    VALUES(c,'batch-uncertain','customer','image',ts+interval '14 seconds',photo,NULL),
          (c,'batch-quoted','customer','image',ts+interval '15 seconds',photo,job);
  IF EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id WHERE m.message_id='batch-uncertain')
     OR NOT EXISTS (SELECT FROM inbound_intake.links l JOIN messages m ON m.id=l.source_id
       WHERE m.message_id='batch-quoted' AND l.anchor=job AND l.kind='file') THEN
    RAISE EXCEPTION 'only an explicit quote can cross an unrelated response';
  END IF;
END $$;

ROLLBACK;
