-- ============================================================
-- Varrios portaal v2 — fix: lidocaïne op de amfi-boodschappenlijst (15/12/2026)
-- Lidocaïne stond niet op de boodschappenlijst: het product kreeg geen "per" (aantal per amfetamine),
-- omdat de naam anders geschreven is (bv. zonder ï) of het op 0 stond.
--   1. elk product waarvan de naam met "lidoca" begint → 2 per amfetamine (0,1 kg per stuk), als het op 0 / leeg stond
--   2. staat er nergens lidocaïne in de winkels → de winkel "Lidocaïne-locatie" wordt toegevoegd
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================

-- 1. bestaand lidocaïne-product: per = 2 (en gewicht 0,1 als dat ontbreekt)
update portal_settings set amfi = jsonb_set(amfi, '{winkels}', (
  select jsonb_agg(
           case when jsonb_typeof(y.w -> 'producten') = 'array' then jsonb_set(y.w, '{producten}', (
             select coalesce(jsonb_agg(
                      case when translate(lower(trim(x.p ->> 'naam')), 'ïíìîëéèêäáàâöóòôüúùû' || chr(776) || chr(769) || chr(768), 'iiiieeeeaaaaoooouuuu') like 'lidoca%'
                                and coalesce(case when jsonb_typeof(x.p -> 'per') = 'number' then (x.p ->> 'per')::numeric end, 0) = 0
                           then x.p || '{"per": 2}'::jsonb
                                    || case when coalesce(case when jsonb_typeof(x.p -> 'gewicht') = 'number' then (x.p ->> 'gewicht')::numeric end, 0) = 0
                                            then '{"gewicht": 0.1}'::jsonb else '{}'::jsonb end
                           else x.p end order by x.o), '[]'::jsonb)
               from jsonb_array_elements(y.w -> 'producten') with ordinality as x(p, o)))
           else y.w end order by y.wo)
    from jsonb_array_elements(amfi -> 'winkels') with ordinality as y(w, wo)))
  where id = true and jsonb_typeof(amfi -> 'winkels') = 'array';

-- 2. nergens lidocaïne? dan de winkel toevoegen
update portal_settings set amfi = jsonb_set(coalesce(amfi, '{}'::jsonb), '{winkels}',
    (case when jsonb_typeof(amfi -> 'winkels') = 'array' then amfi -> 'winkels' else '[]'::jsonb end) || '[
      {"naam": "Lidocaïne-locatie", "info": "Postcode 9141 — de NPC aan de achterkant verkoopt het", "inkoop": false, "producten": [
        {"naam": "Lidocaïne", "prijs": 2500, "zwart": true, "per": 2, "gewicht": 0.1}]}]'::jsonb)
  where id = true and not exists (
    select 1
      from jsonb_array_elements(case when jsonb_typeof(amfi -> 'winkels') = 'array' then amfi -> 'winkels' else '[]'::jsonb end) w,
           jsonb_array_elements(case when jsonb_typeof(w -> 'producten') = 'array' then w -> 'producten' else '[]'::jsonb end) p
     where translate(lower(trim(p ->> 'naam')), 'ïíìîëéèêäáàâöóòôüúùû' || chr(776) || chr(769) || chr(768), 'iiiieeeeaaaaoooouuuu') like 'lidoca%');

-- controle: alle producten met hun aantal per amfetamine (lidocaïne moet per = 2 hebben)
select w ->> 'naam' as winkel, p ->> 'naam' as product, p ->> 'prijs' as prijs, p ->> 'zwart' as zwart,
       p ->> 'per' as per_amfetamine, p ->> 'gewicht' as kg_per_stuk
  from portal_settings s,
       jsonb_array_elements(s.amfi -> 'winkels') w,
       jsonb_array_elements(case when jsonb_typeof(w -> 'producten') = 'array' then w -> 'producten' else '[]'::jsonb end) p
 where s.id = true;
