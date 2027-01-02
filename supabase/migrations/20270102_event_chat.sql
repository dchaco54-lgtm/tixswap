begin;
create table public.event_chat_rooms (
 id uuid primary key default gen_random_uuid(),
 event_id uuid not null unique references public.events on delete cascade,
 opens_at timestamptz not null, closes_at timestamptz not null,
 is_locked boolean not null default false, created_at timestamptz not null default now()
);
create table public.event_chat_messages (
 id uuid primary key default gen_random_uuid(),
 room_id uuid not null references public.event_chat_rooms on delete cascade,
 sender_id uuid not null references public.profiles,
 body text not null check (length(body) between 1 and 600),
 tag text not null default 'general' check(tag in ('general','fila','carpool','carrete','fanclub')),
 is_flagged boolean not null default false, created_at timestamptz not null default now()
);
create index chat_page on public.event_chat_messages(room_id,created_at desc,id desc);
create index chat_rate on public.event_chat_messages(sender_id,created_at desc);
create table public.event_chat_reports (
 id uuid primary key default gen_random_uuid(),
 message_id uuid not null references public.event_chat_messages on delete cascade,
 reported_by uuid not null references public.profiles,
 reason text not null check(length(btrim(reason)) between 1 and 400),
 support_ticket_id uuid references public.support_tickets on delete set null,
 created_at timestamptz not null default now(), unique(message_id,reported_by)
);
-- Private delivery state, never exposed as presence.
create table public.event_chat_activity (
 room_id uuid references public.event_chat_rooms on delete cascade,
 user_id uuid references public.profiles on delete cascade,
 seen_at timestamptz not null default now(), primary key(room_id,user_id)
);
create index chat_recent on public.event_chat_activity(room_id,seen_at);
alter table public.event_chat_rooms enable row level security;
alter table public.event_chat_messages enable row level security;
alter table public.event_chat_reports enable row level security;
alter table public.event_chat_activity enable row level security;
revoke all on public.event_chat_rooms,public.event_chat_messages,public.event_chat_reports,public.event_chat_activity from public,anon,authenticated;
grant select on public.event_chat_rooms,public.event_chat_messages,public.event_chat_reports to authenticated;
grant insert(room_id,sender_id,body,tag) on public.event_chat_messages to authenticated;
grant insert(message_id,reported_by,reason) on public.event_chat_reports to authenticated;

create function public.chat_sync() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.event_chat_rooms(event_id,opens_at,closes_at)
 values(new.id,new.starts_at-interval '168 hours',new.starts_at+interval '24 hours')
 on conflict(event_id) do update set opens_at=excluded.opens_at, closes_at=excluded.closes_at;
 return new;
end $$;
create trigger chat_sync after insert or update of starts_at on public.events for each row execute function public.chat_sync();
insert into public.event_chat_rooms(event_id,opens_at,closes_at)
 select id,starts_at-interval '168 hours',starts_at+interval '24 hours' from public.events;

create function public.chat_admin() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.profiles where id=auth.uid() and is_blocked=false and app_role='admin')
$$;
create function public.chat_access(rid uuid, writing boolean) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.event_chat_rooms r join public.events e on e.id=r.event_id
 join public.profiles p on p.id=auth.uid() and p.is_blocked=false
 where r.id=rid and (e.status is null or e.status in ('active','published'))
 and now()>=r.opens_at and (not r.is_locked or (not writing and public.chat_admin()))
 and (not writing or now()<r.closes_at))
$$;
create policy chat_rooms_read on public.event_chat_rooms for select to authenticated using(public.chat_access(id,false));
create policy chat_read on public.event_chat_messages for select to authenticated using(public.chat_access(room_id,false));
create policy chat_write on public.event_chat_messages for insert to authenticated
 with check(sender_id=auth.uid() and public.chat_access(room_id,true));
create policy reports_read on public.event_chat_reports for select to authenticated using(public.chat_admin());
create policy reports_create on public.event_chat_reports for insert to authenticated
 with check(reported_by=auth.uid() and exists(select from public.event_chat_messages where id=message_id));

create function public.chat_check() returns trigger language plpgsql security definer set search_path='' as $$
declare normalized text;
begin
 if new.sender_id is distinct from auth.uid() or not public.chat_access(new.room_id,true) then
  raise insufficient_privilege;
 end if;
 perform pg_advisory_xact_lock(hashtextextended(new.sender_id::text, 42));
 new.created_at:=clock_timestamp();
 if exists(select from public.event_chat_messages where sender_id=new.sender_id and created_at>new.created_at-interval '3 seconds') then
  raise exception 'CHAT_RATE';
 end if;
 new.body:=btrim(regexp_replace(new.body,'[[:space:]]+',' ','g'));
 normalized:=translate(lower(normalize(new.body,NFKC)),'áéíóúü','aeiouu');
 normalized:=regexp_replace(normalized,'[​‌‍﻿]','','g');
 if length(normalized) not between 1 and 600 then raise exception 'CHAT_LENGTH'; end if;
 if normalized ~ '(https?\s*:|www\s*\.|[[:alnum:]-]+\s*\.\s*(cl|com|net|org|io|me|gg|ly|app|link|xyz|co|es|tv)\M|[[:alnum:]-]+\.[a-z]{2,}\M|whats?\s*ap+p?|wsp|telegram|([0-9][ .()+-]*){9}|\m(vendo|revendo|compro|reventa|ventas?|permuto|ofrezco)\M|[$][ ]*[0-9]|\m(sexo|sexual|porno[[:alpha:]]*|nudes?|pack sexual|pene|vagina|follar|culiar|puta|putas)\M)' then
  raise exception 'CHAT_FILTER';
 end if;
 select coalesce(created_at>now()-interval '24 hours',true) into new.is_flagged from public.profiles where id=new.sender_id;
 return new;
end $$;
create trigger chat_check before insert on public.event_chat_messages for each row execute function public.chat_check();

create function public.chat_report() returns trigger language plpgsql security definer set search_path='' as $$
declare m public.event_chat_messages; eid uuid; ticket uuid; details text;
begin
 select * into m from public.event_chat_messages where id=new.message_id;
 if new.reported_by is distinct from auth.uid() or not public.chat_access(m.room_id,false) then
  raise insufficient_privilege;
 end if;
 select event_id into eid from public.event_chat_rooms where id=m.room_id;
 details:=format(E'Motivo: %s\nEvento: /events/%s#comunidad\nMensaje: %s\nAutor: %s\nTexto: %s',new.reason,eid,m.id,m.sender_id,m.body);
 insert into public.support_tickets(user_id,category,subject,message,status,last_message_at,requester_name,requester_email)
 select p.id,'soporte','Reporte de Comunidad · '||eid,details,'open',now(),p.full_name,p.email
 from public.profiles p where p.id=new.reported_by returning id into ticket;
 insert into public.support_messages(ticket_id,sender_role,sender_user_id,body)
 values(ticket,'user',new.reported_by,details);
 update public.event_chat_reports set support_ticket_id=ticket where id=new.id;
 return new;
end $$;
create trigger chat_report after insert on public.event_chat_reports for each row execute function public.chat_report();

create function public.chat_notify() returns trigger language plpgsql security definer set search_path='' as $$
declare destination text; event_title text;
begin
 select '/events/'||e.id||'#comunidad',e.title into destination,event_title
 from public.event_chat_rooms r join public.events e on e.id=r.event_id where r.id=new.room_id;
 insert into public.notifications(user_id,type,title,body,link,is_read)
 select a.user_id,'event_chat','Comunidad · '||event_title,'Hay mensajes nuevos en la comunidad del evento.',destination,false
 from public.event_chat_activity a join public.profiles p on p.id=a.user_id and p.is_blocked=false
 where a.room_id=new.room_id and a.user_id<>new.sender_id
 and a.seen_at between now()-interval '24 hours' and now()-interval '45 seconds'
 and not exists(select from public.notifications n where n.user_id=a.user_id and n.link=destination and not n.is_read);
 return new;
end $$;
create trigger chat_notify after insert on public.event_chat_messages for each row execute function public.chat_notify();

-- Internal only. Never expose a lookup by arbitrary user id.
create function public.chat_badge(eid uuid,uid uuid) returns text language sql stable set search_path='' as $$
 select case when exists(select from public.orders where event_id=eid and buyer_id=uid and status='paid') then 'buyer'
 when exists(select from public.tickets where event_id=eid and seller_id=uid and status in ('active','available')) then 'seller' end
$$;
create function public.chat_room(eid uuid,locked boolean default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.event_chat_rooms; admin_user boolean:=public.chat_admin(); reason text;
begin
 if locked is not null and not admin_user then raise insufficient_privilege; end if;
 if not exists(select from public.profiles where id=auth.uid() and is_blocked=false) then
  return jsonb_build_object('room',null,'canJoin',false,'reason','Cuenta sin acceso','badge',null);
 end if;
 if locked is not null then
  update public.event_chat_rooms set is_locked=locked where event_id=eid;
 end if;
 select c.* into r from public.event_chat_rooms c join public.events e on e.id=c.event_id
 where e.id=eid and (e.status is null or e.status in ('published','active'));
 reason:=case when r.id is null then 'Evento no disponible' when r.is_locked then 'Comunidad pausada por moderación'
 when now()<r.opens_at then 'La comunidad abre 7 días antes del evento'
 when now()>=r.closes_at then 'Comunidad cerrada · Solo lectura' end;
 return jsonb_build_object('room',case when public.chat_access(r.id,false) then to_jsonb(r) end,
 'canJoin',reason is null,'reason',reason,'admin',admin_user,'badge',public.chat_badge(r.event_id,auth.uid()));
end $$;

create function public.chat_feed(eid uuid,topic text default null,after_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare rid uuid; anchor timestamptz; items jsonb;
begin
 select id into rid from public.event_chat_rooms where event_id=eid;
 if not public.chat_access(rid,false) then raise insufficient_privilege; end if;
 if after_id is not null then
  select created_at into anchor from public.event_chat_messages where id=after_id and room_id=rid;
  if not found then raise exception 'CHAT_CURSOR'; end if;
 end if;
 insert into public.event_chat_activity(room_id,user_id) values(rid,auth.uid())
 on conflict(room_id,user_id) do update set seen_at=now();
 select coalesce(jsonb_agg(to_jsonb(m)||jsonb_build_object('badge',public.chat_badge(eid,m.sender_id))
 order by m.created_at desc,m.id desc),'[]') into items from (
 select * from public.event_chat_messages where room_id=rid and (topic is null or tag=topic)
 and (anchor is null or (created_at,id)<(anchor,after_id)) order by created_at desc,id desc limit 31
 ) m;
 return jsonb_build_object('messages',items-30,'cursor',case when jsonb_array_length(items)>30 then items->29->>'id' end);
end $$;
revoke execute on function public.chat_sync(),public.chat_admin(),public.chat_access(uuid,boolean),
 public.chat_check(),public.chat_notify(),public.chat_report(),public.chat_badge(uuid,uuid),
 public.chat_room(uuid,boolean),public.chat_feed(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.chat_admin(),public.chat_access(uuid,boolean),
 public.chat_room(uuid,boolean),public.chat_feed(uuid,text,uuid) to authenticated;
alter publication supabase_realtime add table public.event_chat_messages;
commit;
