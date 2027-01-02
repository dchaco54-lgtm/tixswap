-- Disposable PostgreSQL only, run from the repository root with psql -v ON_ERROR_STOP=1.
create role authenticated;
create role anon;
create schema auth;
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to anon,authenticated;
create publication supabase_realtime;
create table events(id uuid primary key,starts_at timestamptz,status text,title text);
create table profiles(id uuid primary key,is_blocked boolean,created_at timestamptz,app_role text,full_name text,email text);
create table orders(event_id uuid,buyer_id uuid,status text);
create table tickets(event_id uuid,seller_id uuid,status text);
create table notifications(user_id uuid,type text,title text,body text,link text,is_read boolean);
create table support_tickets(id uuid primary key default gen_random_uuid(),user_id uuid,category text,subject text,message text,status text,last_message_at timestamptz,requester_name text,requester_email text);
create table support_messages(ticket_id uuid,sender_role text,sender_user_id uuid,body text);
insert into profiles(id,is_blocked,created_at,app_role) select md5(i::text)::uuid,i=4,now(),case when i=5 then 'admin' end from generate_series(1,5)i;
insert into events values(md5('event')::uuid,now(),'published','Prueba');
insert into orders values(md5('event')::uuid,md5('2')::uuid,'paid');
insert into tickets values(md5('event')::uuid,md5('3')::uuid,'active');
\i supabase/migrations/20270102_event_chat.sql
create function test_send(msg text,expected text) returns void language plpgsql as $$
begin
 begin
 insert into event_chat_messages(room_id,sender_id,body) values(current_setting('test.room')::uuid,auth.uid(),msg);
 exception when others then
  if sqlerrm=expected or sqlstate=expected then return; end if;
  raise;
 end;
 if expected is not null then raise exception 'Unexpected success %',msg; end if;
end $$;
select set_config('test.room',id::text,false) from event_chat_rooms;
set role anon;
select test_send('hola','42501');
do $$begin perform * from event_chat_messages; raise exception 'anonymous read'; exception when insufficient_privilege then null; end$$;
reset role;
set role authenticated;
do $$
declare eid uuid:=md5('event')::uuid; msg text;
begin
 perform set_config('request.jwt.claim.sub',md5('1'),false);
 foreach msg in array array['vendo a $ 5','porno','sexo','WhatsApp +56','https://foo.cl','foo.com','+56 9 1234 5678'] loop
  perform test_send(msg,'CHAT_FILTER');
 end loop;
 perform test_send('¿Quién va en auto a la fila?',null);
 perform test_send('hola','CHAT_RATE');
 assert (select is_flagged from event_chat_messages);
 perform chat_feed(eid);
 begin perform chat_room(eid,true); raise exception 'lock'; exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub',md5('2'),false);
 assert chat_room(eid)->>'badge'='buyer';
 perform test_send('Nos vemos en la puerta',null);
 insert into event_chat_reports(message_id,reported_by,reason) select id,auth.uid(),'spam' from event_chat_messages limit 1;
 assert not exists(select from event_chat_reports);
 perform set_config('request.jwt.claim.sub',md5('3'),false);
 assert chat_room(eid)->>'badge'='seller';
 perform test_send('Llego a las 20:00',null);
 assert jsonb_array_length(chat_feed(eid)->'messages')=3;
 perform set_config('request.jwt.claim.sub',md5('4'),false);
 perform test_send('hola','42501');
 assert not exists(select from event_chat_messages);
 perform set_config('request.jwt.claim.sub',md5('5'),false);
 assert exists(select from event_chat_reports where support_ticket_id is not null);
 perform chat_room(eid,true);
 perform test_send('hola','42501');
 assert exists(select from event_chat_messages);
 perform set_config('request.jwt.claim.sub',md5('1'),false);
 assert not exists(select from event_chat_messages);
 perform test_send('hola','42501');
end $$;
reset role;
update event_chat_rooms set is_locked=false;
update event_chat_activity set seen_at=now()-interval '2 minutes' where user_id=md5('1')::uuid;
set role authenticated;
select set_config('request.jwt.claim.sub',md5('5'),false);
select test_send('Prueba de aviso',null);
reset role;
do $$begin
 assert (select count(*) from notifications where user_id=md5('1')::uuid)=1;
 assert exists(select from support_messages m join support_tickets t on t.id=m.ticket_id where m.body like '%spam%');
end$$;
update events set starts_at=now()+interval '8 days';
set role authenticated;
select test_send('hola','42501');
do $$begin assert not exists(select from event_chat_messages); end$$;
reset role;
update events set starts_at=now()-interval '25 hours';
set role authenticated;
select test_send('hola','42501');
do $$begin assert exists(select from event_chat_messages); end$$;
reset role;
do $$begin assert (select count(*) from support_tickets)=1; end$$;
update events set starts_at=now();
-- Seed tied timestamps to verify the id tie-breaker independently of rate limiting.
alter table event_chat_messages disable trigger user;
insert into event_chat_messages(room_id,sender_id,body,tag)
 select current_setting('test.room')::uuid,md5('2')::uuid,'Fila '||i,'fila' from generate_series(1,32)i;
alter table event_chat_messages enable trigger user;
set role authenticated;
do $$
declare first_page jsonb; second_page jsonb;
begin
 first_page:=chat_feed(md5('event')::uuid,'fila');
 second_page:=chat_feed(md5('event')::uuid,'fila',(first_page->>'cursor')::uuid);
 assert jsonb_array_length(first_page->'messages')=30;
 assert jsonb_array_length(second_page->'messages')=2;
 assert second_page->>'cursor' is null;
 assert (select count(distinct item->>'id') from jsonb_array_elements((first_page->'messages')||(second_page->'messages')) item)=32;
 assert first_page->'messages'->0->>'badge'='buyer';
 begin
  insert into event_chat_messages(room_id,sender_id,body) values(current_setting('test.room')::uuid,md5('2')::uuid,'suplantación');
  raise exception 'spoof';
 exception when insufficient_privilege then null; end;
end$$;
reset role;
