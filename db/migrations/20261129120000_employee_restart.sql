-- An employee who left and came back: the date they returned (start_date stays the first day, end_date the last day they left).
ALTER TABLE employees ADD COLUMN IF NOT EXISTS restart_date DATE;
