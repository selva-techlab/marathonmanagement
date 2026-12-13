-- EDIT THESE VALUES for your event, then run after schema.sql and migrations/002_organiser_portal.sql.
-- Everything here can also be changed later under Settings in the organiser portal.

insert into event_settings (id, event_name, event_date, venue, expo_info, bank_details) values (
  1,
  'Namakkal Marathon',
  '2027-02-21',
  'District Sports Stadium',
  'Collect your kit on 19-20 Feb, 10 am to 7 pm, at the stadium. Bring this pass and a photo ID.',
  '{"account_name": "YOUR ACCOUNT NAME", "account_number": "YOUR ACCOUNT NUMBER", "ifsc": "YOUR IFSC", "bank": "YOUR BANK AND BRANCH"}'
) on conflict (id) do nothing;

-- Ages are completed years on race day. Fees are in paise (30000 = Rs 300).
insert into race_categories (code, title, min_age, max_age, fee_paise, sort_order) values
  ('5K',    'Fun run',       8,  99, 30000, 1),
  ('10K',   'Timed run',     16, 99, 50000, 2),
  ('21K'  , 'Half marathon', 18, 99, 80000, 3)
on conflict (code) do nothing;

-- The number of bibs is the capacity of each category.
select add_bibs('5K',    'A', 1, 1500);
select add_bibs('10K',   'B', 1, 1000);
select add_bibs('21K'  , 'C', 1, 500);

-- damaged_or_buffer is held back from sale; keep a few for misprints.
-- Kids' sizes: add rows such as ('KIDS 28', 100, 2, 0), or use Settings.
insert into tshirt_inventory (size, total_ordered, damaged_or_buffer, sort_order) values
  ('XS', 200, 5, 1), ('S', 500, 10, 2), ('M', 900, 15, 3), ('L', 800, 15, 4), ('XL', 450, 10, 5), ('XXL', 200, 5, 6)
on conflict (size) do nothing;
