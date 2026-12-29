-- The application now deletes a planned batch without a fixed yield when it has no meal left.
DELETE FROM cooking_batches
WHERE recipe_id IS NOT NULL
    AND fixed_yield IS NULL
    AND NOT EXISTS (SELECT 1 FROM meal_assignments WHERE meal_assignments.batch_id = cooking_batches.id);
