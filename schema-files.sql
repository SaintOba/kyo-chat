-- Run once: allows videos and files up to 25 MB (plus a little room for encryption)
update storage.buckets set file_size_limit = 27262976 where id = 'media';
