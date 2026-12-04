-- =============================================================================
-- Synopses as plain text: no HTML tags or entities in books.synopsis,
-- series.description and merchandise.description.
--
--   1. public.html_to_plain_text(text)   SQL twin of src/lib/plainText.ts (keep both in sync)
--   2. trigger zz_clean_html_text        cleans the three columns on every insert / update
--   3. one-off, idempotent clean-up of the rows that already contain markup
--
-- NOT APPLIED. APPLYING THIS TO PRODUCTION REQUIRES THE OWNER'S EXPLICIT APPROVAL.
-- Step 3 rewrites existing synopses once: back up the three columns or review a dry run first, e.g.
--   select id, synopsis, public.html_to_plain_text(synopsis) from public.books
--    where synopsis ~ '<[a-zA-Z/!]|&(#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z]+);' limit 50;
-- The site already cleans the text when it renders it, so nothing breaks while this is not applied.
-- =============================================================================

-- Never queue behind a running import: give up instead (the file is idempotent, run it again later).
set lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1. html_to_plain_text
-- -----------------------------------------------------------------------------
-- Rules (mirrored in src/lib/plainText.ts):
--   * <script>, <style> blocks and <!-- comments --> are removed with their content.
--   * <br> -> line break; </p> </div> </li> </h1-6> </tr> </blockquote> -> blank line; <li> -> "• ".
--   * Every other tag that looks like a real tag (</?[a-zA-Z][^<>]*>) is removed; "<3" and "a < b" survive.
--   * Entities: a named list, &#NNN; and &#xHH;. NUL, C0 controls (except tab/newline), surrogates and values
--     above U+10FFFF are dropped (never an error). Unknown names stay as written.
--   * Two rounds of tag removal + decoding (so "&amp;nbsp;" is fixed), not more.
--   * U+00A0 -> space, U+FEFF removed, U+200B kept; CRLF -> LF; spaces per line collapsed and trimmed;
--     3+ newlines -> 2; whole text trimmed. NULL or empty result -> NULL.
create or replace function public.html_decode_entities(p text)
returns text
language plpgsql
immutable
parallel safe
set search_path = ''
as $$
declare
  rest text := p;
  outp text := '';
  m    text;
  body text;
  idx  int;
  digits text;
  cp   bigint;
  rep  text;
begin
  loop
    m := (regexp_match(rest, '(&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)'))[1];
    exit when m is null;
    idx := position(m in rest);
    body := substr(m, 2, length(m) - 2);

    if left(body, 1) <> '#' then
      rep := case body
        when 'nbsp' then chr(160)   when 'amp' then '&'          when 'lt' then '<'
        when 'gt' then '>'          when 'quot' then '"'         when 'apos' then ''''
        when 'hellip' then chr(8230) when 'mdash' then chr(8212) when 'ndash' then chr(8211)
        when 'lsquo' then chr(8216) when 'rsquo' then chr(8217)  when 'ldquo' then chr(8220)
        when 'rdquo' then chr(8221) when 'bull' then chr(8226)   when 'middot' then chr(183)
        when 'laquo' then chr(171)  when 'raquo' then chr(187)   when 'copy' then chr(169)
        when 'reg' then chr(174)    when 'trade' then chr(8482)  when 'times' then chr(215)
        else m                      -- unknown name: left as it is
      end;
    else
      if substr(body, 2, 1) in ('x', 'X') then
        digits := ltrim(substr(body, 3), '0');
        if length(digits) > 6 then
          cp := -1;
        elsif digits = '' then
          cp := 0;
        else
          cp := ('x' || lpad(digits, 8, '0'))::bit(32)::int;
        end if;
      else
        digits := ltrim(substr(body, 2), '0');
        if length(digits) > 7 then
          cp := -1;
        elsif digits = '' then
          cp := 0;
        else
          cp := digits::int;
        end if;
      end if;
      if cp <= 0 or (cp < 32 and cp not in (9, 10)) or (cp between 55296 and 57343) or cp > 1114111 then
        rep := '';
      else
        rep := chr(cp::int);
      end if;
    end if;

    outp := outp || left(rest, idx - 1) || rep;
    rest := substr(rest, idx + length(m));
  end loop;
  return outp || rest;
end;
$$;

create or replace function public.html_strip_tags(p text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select regexp_replace(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(p,
                  '<script[\s\S]*?</script\s*>', '', 'gi'),
                '<style[\s\S]*?</style\s*>', '', 'gi'),
              '<!--[\s\S]*?-->', '', 'g'),
            '<br(?:\s[^<>]*)?/?>', chr(10), 'gi'),
          '</(?:p|div|li|h[1-6]|tr|blockquote)\s*>', chr(10) || chr(10), 'gi'),
        '<li(?:\s[^<>]*)?>', chr(10) || chr(8226) || ' ', 'gi'),
      -- Only real HTML element names, with real attributes (name=value): "<Edinburgh at Night>",
      -- "<I love you>", "<Re:Zero>" are text, not tags, and are kept.
      '</?(?:a|abbr|b|big|blockquote|body|br|center|cite|code|col|colgroup|dd|del|dfn|div|dl|dt|em|figcaption|figure|font|h[1-6]|head|hr|html|i|img|ins|kbd|li|mark|meta|o:p|ol|p|pre|q|s|small|span|strike|strong|sub|sup|table|tbody|td|tfoot|th|thead|tr|tt|u|ul|wbr)(?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*\s*=\s*(?:"[^"<>]*"|''[^''<>]*''|[^\s"''<>=]+))*\s*/?>',
      '', 'gi')
$$;

create or replace function public.html_to_plain_text(p text)
returns text
language plpgsql
immutable
parallel safe
set search_path = ''
as $$
declare
  s text;
begin
  if p is null then
    return null;
  end if;
  s := regexp_replace(p, '\r\n?', chr(10), 'g');
  if s ~ '[<&]' then
    -- Two rounds, like the TypeScript twin.
    s := public.html_strip_tags(s);
    if position('&' in s) > 0 then s := public.html_decode_entities(s); end if;
    s := public.html_strip_tags(s);
    if position('&' in s) > 0 then s := public.html_decode_entities(s); end if;
  end if;
  s := replace(s, chr(160), ' ');
  s := replace(s, chr(65279), '');
  s := regexp_replace(s, '[ \t]+', ' ', 'g');
  s := regexp_replace(s, ' ?\n ?', chr(10), 'g');
  s := regexp_replace(s, '\n{3,}', chr(10) || chr(10), 'g');
  s := regexp_replace(s, '^[ \n]+|[ \n]+$', '', 'g');
  return nullif(s, '');
end;
$$;

-- The trigger below is SECURITY INVOKER, so the signed-in admin (authenticated) and the importer (service_role)
-- call these helpers directly. anon never writes the catalog: keep them off the anonymous RPC surface.
revoke execute on function public.html_decode_entities(text), public.html_strip_tags(text), public.html_to_plain_text(text)
  from public, anon;
grant execute on function public.html_decode_entities(text), public.html_strip_tags(text), public.html_to_plain_text(text)
  to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Trigger
-- -----------------------------------------------------------------------------
-- BEFORE triggers fire in name order. The generated `<table>_normalize` triggers (clean_text: trim, blank ->
-- NULL) and `<table>_updated_at` come first; "zz_" sorts after them. The function trims again itself.
create or replace function public.clean_html_text_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  case tg_table_name
    when 'books' then
      if new.synopsis ~ '[<&]' then
        new.synopsis := nullif(btrim(public.html_to_plain_text(new.synopsis)), '');
      end if;
    when 'series', 'merchandise' then
      if new.description ~ '[<&]' then
        new.description := nullif(btrim(public.html_to_plain_text(new.description)), '');
      end if;
    else
      null;
  end case;
  return new;
end;
$$;
revoke execute on function public.clean_html_text_columns() from public, anon, authenticated;

drop trigger if exists zz_clean_html_text on public.books;
create trigger zz_clean_html_text
  before insert or update of synopsis on public.books
  for each row execute function public.clean_html_text_columns();

drop trigger if exists zz_clean_html_text on public.series;
create trigger zz_clean_html_text
  before insert or update of description on public.series
  for each row execute function public.clean_html_text_columns();

drop trigger if exists zz_clean_html_text on public.merchandise;
create trigger zz_clean_html_text
  before insert or update of description on public.merchandise
  for each row execute function public.clean_html_text_columns();

-- -----------------------------------------------------------------------------
-- 3. One-off clean-up (idempotent: a second run matches nothing)
-- -----------------------------------------------------------------------------
-- Triggers that fire when only synopsis / description is updated:
--   books:        books_normalize (cheap, trims text), books_updated_at (sets updated_at = now()),
--                 zz_clean_html_text (this file; runs the function once more on already clean text).
--                 books_series_cover, books_link_regular, books_adopt_specials and books_search_text are all
--                 "UPDATE OF <other columns>" triggers and do NOT fire when only synopsis changes.
--   series:       series_normalize, series_updated_at, zz_clean_html_text. series_refresh_book_search is
--                 "UPDATE OF title, original_title": not fired.
--   merchandise:  merchandise_normalize, merchandise_updated_at, merchandise_normalize_preview (cheap),
--                 zz_clean_html_text.
-- So nothing heavy runs. Side effect to know about: updated_at of every cleaned row becomes now().
update public.books
   set synopsis = public.html_to_plain_text(synopsis)
 where synopsis ~ '<[a-zA-Z/!]|&(#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z]+);'
   and synopsis is distinct from public.html_to_plain_text(synopsis);

update public.series
   set description = public.html_to_plain_text(description)
 where description ~ '<[a-zA-Z/!]|&(#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z]+);'
   and description is distinct from public.html_to_plain_text(description);

update public.merchandise
   set description = public.html_to_plain_text(description)
 where description ~ '<[a-zA-Z/!]|&(#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z]+);'
   and description is distinct from public.html_to_plain_text(description);
