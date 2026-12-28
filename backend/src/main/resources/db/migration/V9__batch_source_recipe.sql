ALTER TABLE cooking_batches ADD COLUMN source_recipe_id BIGINT;
ALTER TABLE cooking_batches ADD CONSTRAINT cooking_batch_source_recipe
    FOREIGN KEY (household_id, source_recipe_id) REFERENCES recipes (household_id, id);

-- A cooked batch keeps its fixed yield. Its source recipe is unknown when it was cooked before this migration.
ALTER TABLE cooking_batches DROP CONSTRAINT cooking_batches_check;
ALTER TABLE cooking_batches ADD CONSTRAINT cooking_batch_state CHECK (
    (recipe_id IS NOT NULL AND cooked_yield IS NULL AND prepared_portions IS NULL AND recipe_snapshot IS NULL
        AND source_recipe_id IS NULL)
    OR
    (recipe_id IS NULL AND cooked_yield IS NOT NULL AND prepared_portions IS NOT NULL AND recipe_snapshot IS NOT NULL)
);
