-- Pin protection to the existing account ID once. The last date with no
-- preceding study day starts the most recent run, even if it has lapsed.
INSERT OR IGNORE INTO user_settings (user_id, key, value)
SELECT u.id, 'protected_streak_start', COALESCE((
    SELECT MAX(a.study_date) FROM study_activity a
    WHERE a.user_id = u.id AND NOT EXISTS (
        SELECT 1 FROM study_activity prev
        WHERE prev.user_id = u.id AND prev.study_date = date(a.study_date, '-1 day')
    )
), '0001-01-01')
FROM users u WHERE u.username = 'swong';
