SELECT 'CREATE DATABASE alaala_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'alaala_test')\gexec
