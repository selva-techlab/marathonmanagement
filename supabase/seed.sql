-- EDIT THESE VALUES for your event, then run after schema.sql.

insert into event_settings (id, event_name, event_date, venue, expo_info, bank_details) values (
  1,
  'Namma Ooru Marathon',
  '2027-02-21',
  'District Sports Stadium',
  'Collect your kit on 19-20 Feb, 10 am to 7 pm, at the stadium. Bring this pass and a photo ID.',
  '{"account_name": "YOUR ACCOUNT NAME", "account_number": "YOUR ACCOUNT NUMBER", "ifsc": "YOUR IFSC", "bank": "YOUR BANK AND BRANCH"}'
) on conflict (id) do nothing;

-- Ages are completed years on race day. Fees are in paise (30000 = Rs 300).
insert into race_categories (code, title, min_age, max_age, fee_paise, sort_order) values
  ('5K',    'Fun run',       8,  99, 30000, 1),
  ('10K',   'Timed run',     16, 99, 50000, 2),
  ('21.1K', 'Half marathon', 18, 99, 80000, 3)
on conflict (code) do nothing;

-- The number of bibs is the capacity of each category.
select add_bibs('5K',    'A', 1, 1500);
select add_bibs('10K',   'B', 1, 1000);
select add_bibs('21.1K', 'C', 1, 500);

-- damaged_or_buffer is held back from sale; keep a few for misprints.
insert into tshirt_inventory (size, total_ordered, damaged_or_buffer) values
  ('XS', 200, 5), ('S', 500, 10), ('M', 900, 15), ('L', 800, 15), ('XL', 450, 10), ('XXL', 200, 5)
on conflict (size) do nothing;
