-- psql reads this file directly so Windows PowerShell 5.1 cannot alter the
-- quoting of the mixed-case dbo."Reports" identifier.
SELECT current_database(), to_regclass('"dbo"."Reports"') IS NOT NULL;
