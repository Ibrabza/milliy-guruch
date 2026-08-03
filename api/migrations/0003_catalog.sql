-- 0003_catalog.sql
-- Master data: warehouses, categories, suppliers, customers, products.

-- ---------------------------------------------------------------------------
-- Warehouses
-- ---------------------------------------------------------------------------
CREATE TABLE warehouses (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code       text        NOT NULL,
    name       text        NOT NULL,
    address    text,
    is_active  boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT warehouses_code_key UNIQUE (code)
);

SELECT attach_touch_trigger('warehouses');

COMMENT ON TABLE warehouses IS
    'Physical stock locations. No soft delete: a warehouse referenced by stock is protected by ON DELETE RESTRICT, and a closed one is simply is_active = false.';

-- ---------------------------------------------------------------------------
-- Product categories (a tree)
-- ---------------------------------------------------------------------------
CREATE TABLE product_categories (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- ON DELETE RESTRICT: deleting a parent must not silently orphan or
    -- cascade-delete a whole product tree. Re-parent the children first.
    parent_id  bigint      REFERENCES product_categories (id) ON DELETE RESTRICT,
    name       text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT product_categories_no_self_parent CHECK (parent_id IS DISTINCT FROM id)
);

-- Sibling names must be unique. Two indexes because NULL parent_id (root
-- categories) would not collide under a plain UNIQUE (parent_id, name).
CREATE UNIQUE INDEX product_categories_child_name_key
    ON product_categories (parent_id, lower(name))
    WHERE parent_id IS NOT NULL;

CREATE UNIQUE INDEX product_categories_root_name_key
    ON product_categories (lower(name))
    WHERE parent_id IS NULL;

SELECT attach_touch_trigger('product_categories');

-- ---------------------------------------------------------------------------
-- Suppliers
-- ---------------------------------------------------------------------------
CREATE TABLE suppliers (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code       text        NOT NULL,
    name       text        NOT NULL,
    tax_id     text,
    phone      text,
    email      text,
    address    text,
    is_active  boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT suppliers_code_key UNIQUE (code)
);

SELECT attach_touch_trigger('suppliers');

-- ---------------------------------------------------------------------------
-- Customers (soft deleted -- requirement 7)
-- ---------------------------------------------------------------------------
CREATE TABLE customers (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code               text        NOT NULL,
    name               text        NOT NULL,
    tax_id             text,
    phone              text,
    email              text,
    address            text,
    credit_limit       numeric(18, 2) NOT NULL DEFAULT 0,
    payment_terms_days integer        NOT NULL DEFAULT 0,
    is_active          boolean     NOT NULL DEFAULT true,
    deleted_at         timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),

    -- Codes stay unique across soft deleted rows too: a retired customer code
    -- must never be handed to somebody else, or old orders become ambiguous.
    CONSTRAINT customers_code_key            UNIQUE (code),
    CONSTRAINT customers_credit_limit_check  CHECK (credit_limit >= 0),
    CONSTRAINT customers_payment_terms_check CHECK (payment_terms_days >= 0)
);

CREATE INDEX customers_active_name_idx
    ON customers (lower(name))
    WHERE deleted_at IS NULL;

CREATE INDEX customers_name_trgm_idx
    ON customers USING gin (name gin_trgm_ops)
    WHERE deleted_at IS NULL;

SELECT attach_touch_trigger('customers');

COMMENT ON COLUMN customers.deleted_at IS
    'Soft delete. Customers appear in historical orders and must never be hard deleted; every FK to this table is ON DELETE RESTRICT as a second line of defence.';

-- ---------------------------------------------------------------------------
-- Products (soft deleted -- requirement 7)
-- ---------------------------------------------------------------------------
CREATE TABLE products (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sku                 text            NOT NULL,
    barcode             text,
    name                text            NOT NULL,
    description         text,
    -- RESTRICT: a category with products in it cannot be deleted. Moving the
    -- products out first is a deliberate act, not a side effect.
    category_id         bigint          NOT NULL REFERENCES product_categories (id) ON DELETE RESTRICT,
    -- RESTRICT + NULLable: the product survives losing its supplier record only
    -- by being re-pointed explicitly; we never want a silent SET NULL to hide
    -- that a sourcing relationship was destroyed.
    primary_supplier_id bigint          REFERENCES suppliers (id) ON DELETE RESTRICT,
    unit_of_measure     unit_of_measure NOT NULL,
    base_price          numeric(18, 4)  NOT NULL DEFAULT 0,
    default_cost        numeric(18, 4)  NOT NULL DEFAULT 0,
    reorder_point       numeric(18, 4)  NOT NULL DEFAULT 0,
    is_active           boolean         NOT NULL DEFAULT true,
    deleted_at          timestamptz,
    created_at          timestamptz     NOT NULL DEFAULT now(),
    updated_at          timestamptz     NOT NULL DEFAULT now(),

    -- Requirement 4: SKU and barcode are unique. Deliberately unique across
    -- soft deleted rows as well -- a SKU is retired, never recycled.
    CONSTRAINT products_sku_key             UNIQUE (sku),
    CONSTRAINT products_barcode_key         UNIQUE (barcode),
    CONSTRAINT products_base_price_check    CHECK (base_price >= 0),
    CONSTRAINT products_default_cost_check  CHECK (default_cost >= 0),
    CONSTRAINT products_reorder_point_check CHECK (reorder_point >= 0)
);

-- Catalogue browsing: "active products in category X".
CREATE INDEX products_category_idx
    ON products (category_id)
    WHERE deleted_at IS NULL;

CREATE INDEX products_supplier_idx
    ON products (primary_supplier_id)
    WHERE deleted_at IS NULL AND primary_supplier_id IS NOT NULL;

-- Free text lookup from the sales desk ("that 25kg basmati bag").
CREATE INDEX products_name_trgm_idx
    ON products USING gin (name gin_trgm_ops)
    WHERE deleted_at IS NULL;

SELECT attach_touch_trigger('products');

COMMENT ON COLUMN products.barcode IS
    'Nullable: many wholesale lines have no barcode. A UNIQUE constraint permits many NULLs, so this stays enforceable.';
COMMENT ON COLUMN products.reorder_point IS
    'Company wide default low-stock threshold. Overridable per warehouse in product_warehouse_settings.';

-- ---------------------------------------------------------------------------
-- Alternate suppliers for a product
-- ---------------------------------------------------------------------------
CREATE TABLE product_suppliers (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- RESTRICT rather than CASCADE: products are soft deleted, so a hard DELETE
    -- on products is always a mistake and should fail loudly here.
    product_id     bigint         NOT NULL REFERENCES products (id)  ON DELETE RESTRICT,
    supplier_id    bigint         NOT NULL REFERENCES suppliers (id) ON DELETE RESTRICT,
    supplier_sku   text,
    last_cost      numeric(18, 4),
    lead_time_days integer,
    created_at     timestamptz    NOT NULL DEFAULT now(),
    updated_at     timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT product_suppliers_product_supplier_key UNIQUE (product_id, supplier_id),
    CONSTRAINT product_suppliers_last_cost_check      CHECK (last_cost IS NULL OR last_cost >= 0),
    CONSTRAINT product_suppliers_lead_time_check      CHECK (lead_time_days IS NULL OR lead_time_days >= 0)
);

CREATE INDEX product_suppliers_supplier_idx ON product_suppliers (supplier_id);

SELECT attach_touch_trigger('product_suppliers');

-- ---------------------------------------------------------------------------
-- Per-warehouse stocking policy
-- ---------------------------------------------------------------------------
CREATE TABLE product_warehouse_settings (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id      bigint         NOT NULL REFERENCES products (id)   ON DELETE RESTRICT,
    warehouse_id    bigint         NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
    reorder_point   numeric(18, 4) NOT NULL DEFAULT 0,
    target_quantity numeric(18, 4),
    created_at      timestamptz    NOT NULL DEFAULT now(),
    updated_at      timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT product_warehouse_settings_key           UNIQUE (product_id, warehouse_id),
    CONSTRAINT product_warehouse_settings_reorder_check CHECK (reorder_point >= 0),
    CONSTRAINT product_warehouse_settings_target_check  CHECK (target_quantity IS NULL OR target_quantity >= reorder_point)
);

SELECT attach_touch_trigger('product_warehouse_settings');

COMMENT ON TABLE product_warehouse_settings IS
    'Optional per-warehouse override of products.reorder_point. A central depot and a city branch hold different depths of the same SKU.';
