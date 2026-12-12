-- Review Desk: Optional instructor grade/score column on published review decisions

alter table public.review_decisions
  add column if not exists grade text
  constraint review_decisions_grade_length check (grade is null or length(trim(grade)) <= 32);
