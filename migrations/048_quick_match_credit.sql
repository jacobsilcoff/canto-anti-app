CREATE TABLE quick_match_credits (
    card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    study_date TEXT NOT NULL,
    round_id TEXT NOT NULL,
    PRIMARY KEY (card_id, study_date)
);

CREATE INDEX idx_quick_match_round ON quick_match_credits (round_id);
