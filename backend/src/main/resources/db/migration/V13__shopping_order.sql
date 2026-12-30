ALTER TABLE households ADD COLUMN shopping_order_version BIGINT NOT NULL DEFAULT 0 CHECK (shopping_order_version >= 0);
ALTER TABLE shopping_list_items ADD CONSTRAINT shopping_list_items_household_item UNIQUE (household_id, id);

-- The key is the lowercase, normalized name of the group, because the fixed types have no row of their own.
CREATE TABLE shopping_group_order (
    household_id BIGINT NOT NULL REFERENCES households (id),
    group_key TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    PRIMARY KEY (household_id, group_key),
    UNIQUE (household_id, position)
);

-- A row counts only while its entry is in this group. The previous release can delete an item, so its row goes with it.
-- An entry that changed group is at_end: it comes after the entries without a row, until a parent moves it.
CREATE TABLE shopping_entry_order (
    household_id BIGINT NOT NULL REFERENCES households (id),
    group_key TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    ingredient_id BIGINT,
    item_id BIGINT,
    at_end BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (household_id, group_key, position),
    UNIQUE (household_id, ingredient_id),
    UNIQUE (household_id, item_id),
    FOREIGN KEY (household_id, ingredient_id) REFERENCES ingredients (household_id, id),
    FOREIGN KEY (household_id, item_id) REFERENCES shopping_list_items (household_id, id) ON DELETE CASCADE,
    CHECK (num_nonnulls(ingredient_id, item_id) = 1)
);
