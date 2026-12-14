ALTER TABLE textbooks ADD COLUMN study_pack_json TEXT;

CREATE TABLE textbook_study_audio (
    textbook_id INTEGER NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
    unit_number INTEGER NOT NULL,
    clip_number INTEGER NOT NULL,
    mp3 BLOB NOT NULL,
    PRIMARY KEY (textbook_id, unit_number, clip_number)
);
