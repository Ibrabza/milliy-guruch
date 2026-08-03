-- ---------------------------------------------------------------------------
-- Generated identifiers for counter-created rows
-- ---------------------------------------------------------------------------
--
-- `products.sku` and `customers.code` are NOT NULL and unique, because both are
-- printed on documents and neither may ever be recycled. The wholesale screens
-- ask for neither: someone adding "Яблоки" at the counter has no article number
-- in mind and inventing a field for them to type one would produce collisions
-- and typos, not identifiers.
--
-- These sequences supply them instead. Separate from the identity columns on
-- purpose: an id is a database key and a SKU is a business identifier, and
-- deriving one from the other would tie the two together for good.

CREATE SEQUENCE wholesale_sku_seq AS bigint START 1;
CREATE SEQUENCE wholesale_customer_code_seq AS bigint START 1;

-- Existing rows may already occupy the ART-/CL- namespace if this is not a
-- fresh database. Start each sequence past whatever is already there, so the
-- first generated value cannot collide with one somebody typed by hand.
SELECT setval(
    'wholesale_sku_seq',
    GREATEST(
        1,
        COALESCE((SELECT MAX(NULLIF(regexp_replace(sku, '^ART-', ''), '')::bigint)
                    FROM products
                   WHERE sku ~ '^ART-[0-9]+$'), 0) + 1
    ),
    false
);

SELECT setval(
    'wholesale_customer_code_seq',
    GREATEST(
        1,
        COALESCE((SELECT MAX(NULLIF(regexp_replace(code, '^CL-', ''), '')::bigint)
                    FROM customers
                   WHERE code ~ '^CL-[0-9]+$'), 0) + 1
    ),
    false
);
