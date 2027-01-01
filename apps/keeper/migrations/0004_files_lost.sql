-- Of the files a night found gone from the library's bucket, those a row of a library still named
-- (#839): they were lost and not deleted, and their copies run out after 28 days.
ALTER TABLE backups ADD COLUMN files_lost INTEGER NOT NULL DEFAULT 0;
