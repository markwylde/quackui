-- A small shop for the Postgres source browser test, with a role that may only read it.
CREATE TABLE products (id int PRIMARY KEY, name text NOT NULL, category text NOT NULL);
COMMENT ON TABLE products IS 'What we sell';
CREATE TABLE sales (
  id int PRIMARY KEY,
  product_id int NOT NULL REFERENCES products(id),
  sold_on date NOT NULL,
  amount numeric(10, 2) NOT NULL
);
INSERT INTO products VALUES (1, 'Kettle', 'Kitchen'), (2, 'Toaster', 'Kitchen'), (3, 'Lamp', 'Living');
INSERT INTO sales SELECT g, 1 + g % 3, DATE '2026-01-01' + g % 90, 10 + g % 40 FROM generate_series(1, 300) g;
CREATE VIEW sales_by_category AS
  SELECT p.category, sum(s.amount) AS total FROM sales s JOIN products p ON p.id = s.product_id GROUP BY 1;
CREATE ROLE reporting LOGIN PASSWORD 'read-only-pass';
GRANT USAGE ON SCHEMA public TO reporting;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO reporting;
