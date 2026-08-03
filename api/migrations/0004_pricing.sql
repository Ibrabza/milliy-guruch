-- 0004_pricing.sql
-- Price lists, quantity break tiers, and the customer -> price list link.

CREATE TABLE price_lists (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code       text        NOT NULL,
    name       text        NOT NULL,
    currency   char(3)     NOT NULL DEFAULT 'UZS',
    is_default boolean     NOT NULL DEFAULT false,
    is_active  boolean     NOT NULL DEFAULT true,
    valid_from date        NOT NULL DEFAULT current_date,
    valid_to   date,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT price_lists_code_key      UNIQUE (code),
    CONSTRAINT price_lists_validity_check CHECK (valid_to IS NULL OR valid_to >= valid_from)
);

-- At most one fallback list for customers that have none assigned.
CREATE UNIQUE INDEX price_lists_single_default_idx
    ON price_lists ((is_default))
    WHERE is_default;

SELECT attach_touch_trigger('price_lists');

-- ---------------------------------------------------------------------------
-- Price list lines: one row per (list, product, quantity tier, date range)
-- ---------------------------------------------------------------------------
CREATE TABLE price_list_items (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- CASCADE: the lines are worthless without their header, and a price list
    -- is reference data, not a document referenced by the ledger.
    price_list_id bigint         NOT NULL REFERENCES price_lists (id) ON DELETE CASCADE,
    -- RESTRICT: products are soft deleted; a hard delete must fail here.
    product_id    bigint         NOT NULL REFERENCES products (id)    ON DELETE RESTRICT,
    min_quantity  numeric(18, 4) NOT NULL DEFAULT 0,
    unit_price    numeric(18, 4) NOT NULL,
    valid_from    date           NOT NULL DEFAULT current_date,
    valid_to      date,
    created_at    timestamptz    NOT NULL DEFAULT now(),
    updated_at    timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT price_list_items_min_quantity_check CHECK (min_quantity >= 0),
    CONSTRAINT price_list_items_unit_price_check   CHECK (unit_price >= 0),
    CONSTRAINT price_list_items_validity_check     CHECK (valid_to IS NULL OR valid_to >= valid_from),

    -- The real invariant: for one product, in one list, at one quantity tier,
    -- two rows may never cover the same calendar day. Without this you get two
    -- valid prices for the same sale and the answer depends on row order.
    CONSTRAINT price_list_items_no_overlap EXCLUDE USING gist (
        price_list_id WITH =,
        product_id    WITH =,
        min_quantity  WITH =,
        daterange(valid_from, valid_to, '[]') WITH &&
    )
);

-- Price resolution walks: list -> product -> largest tier <= order quantity.
CREATE INDEX price_list_items_lookup_idx
    ON price_list_items (price_list_id, product_id, min_quantity DESC);

CREATE INDEX price_list_items_product_idx
    ON price_list_items (product_id);

SELECT attach_touch_trigger('price_list_items');

COMMENT ON COLUMN price_list_items.min_quantity IS
    'Quantity break: the row applies when the ordered quantity is >= this value. Pick the highest matching tier.';

-- ---------------------------------------------------------------------------
-- Customer -> price list
-- ---------------------------------------------------------------------------
-- Added by ALTER rather than declared in 0003 so that the pricing concern stays
-- in one migration.
ALTER TABLE customers
    ADD COLUMN price_list_id bigint;

-- RESTRICT: deleting a price list that customers are pointed at would silently
-- reprice them at products.base_price. Reassign the customers first.
ALTER TABLE customers
    ADD CONSTRAINT customers_price_list_id_fkey
    FOREIGN KEY (price_list_id) REFERENCES price_lists (id) ON DELETE RESTRICT;

CREATE INDEX customers_price_list_idx
    ON customers (price_list_id)
    WHERE price_list_id IS NOT NULL;

COMMENT ON COLUMN customers.price_list_id IS
    'Optional. Resolution order for a sale price: customer price list tier -> default price list tier -> products.base_price.';
