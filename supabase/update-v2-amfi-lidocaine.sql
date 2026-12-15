-- ============================================================
-- Varrios portaal v2 — fix: lidocaïne op de amfi-boodschappenlijst (15/12/2026)
-- update-v2-amfi-zelf-inkopen.sql herkende het product lidocaïne niet (naam anders geschreven, bv. zonder ï),
-- waardoor het geen "per" kreeg en niet op de boodschappenlijst stond.
-- Dit zet lidocaïne op 2 per amfetamine (0,1 kg per stuk), ook als het al op 0 stond.
-- Voer dit uit in de Supabase SQL Editor (New query > plak > Run). Opnieuw uitvoeren kan geen kwaad.
-- ============================================================
update portal_settings set amfi = jsonb_set(amfi, '{winkels}', (
  select jsonb_agg(
           case when jsonb_typeof(y.w -> 'producten') = 'array' then jsonb_set(y.w, '{producten}', (
             select coalesce(jsonb_agg(
                      case when translate(lower(trim(x.p ->> 'naam')), 'ïíìîëéèêäáàâöóòôüúùû' || chr(776) || chr(769) || chr(768), 'iiiieeeeaaaaoooouuuu') = 'lidocaine'
                                and coalesce(case when jsonb_typeof(x.p -> 'per') = 'number' then (x.p ->> 'per')::numeric end, 0) = 0
                           then x.p || '{"per": 2}'::jsonb
                                    || case when coalesce(case when jsonb_typeof(x.p -> 'gewicht') = 'number' then (x.p ->> 'gewicht')::numeric end, 0) = 0
                                            then '{"gewicht": 0.1}'::jsonb else '{}'::jsonb end
                           else x.p end order by x.o), '[]'::jsonb)
               from jsonb_array_elements(y.w -> 'producten') with ordinality as x(p, o)))
           else y.w end order by y.wo)
    from jsonb_array_elements(amfi -> 'winkels') with ordinality as y(w, wo)))
  where id = true and jsonb_typeof(amfi -> 'winkels') = 'array';

-- controle: de boodschappenlijst voor 30 amfetamine (Lidocaïne-locatie moet erbij staan, 60 stuks, € 150.000 zwart)
select w ->> 'naam' as winkel, i ->> 'naam' as product, i ->> 'aantal' as aantal, i ->> 'totaal' as totaal, i ->> 'zwart' as zwart
  from jsonb_array_elements(_amfi_boodschappen(30) -> 'winkels') w, jsonb_array_elements(w -> 'items') i;
