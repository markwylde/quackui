import type { DuckDBConnection } from "@duckdb/node-api";
import { buildDays, type Day, demandFactor, END_DATE, START_DATE } from "./calendar.ts";
import { Rng, shuffled, WeightedSampler, zipfWeights } from "./prng.ts";
import type { ScaleParams } from "./scale.ts";
import type { Table } from "./schema.ts";
import { createTables, TableWriter } from "./writer.ts";

// ---------------------------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------------------------

type Category = {
  name: string;
  subcategories: string[];
  brands: string[];
  nouns: string[];
  medianPrice: number;
  returnRate: number;
  returnReasons: string[];
};

export const CATEGORIES: Category[] = [
  {
    name: "Electronics",
    subcategories: ["Phones", "Laptops", "Audio", "Accessories"],
    brands: ["Voltix", "Nimbus", "Arcwave", "Pixelon"],
    nouns: ["Phone", "Laptop", "Headphones", "Speaker", "Charger", "Tablet", "Earbuds", "Monitor"],
    medianPrice: 180,
    returnRate: 0.12,
    returnReasons: ["Defective", "Not as described", "Changed mind", "Better price elsewhere"],
  },
  {
    name: "Apparel",
    subcategories: ["Menswear", "Womenswear", "Footwear", "Kids"],
    brands: ["Northloom", "Velvet & Pine", "Strider", "Kindling"],
    nouns: ["Jacket", "Shirt", "Jeans", "Sneakers", "Dress", "Hoodie", "Boots", "Sweater"],
    medianPrice: 45,
    returnRate: 0.2,
    returnReasons: ["Wrong size", "Changed mind", "Not as described", "Defective"],
  },
  {
    name: "Home",
    subcategories: ["Kitchen", "Furniture", "Bedding", "Decor"],
    brands: ["Hearthly", "Oakden", "Lumen Lane", "Casa Nova"],
    nouns: ["Pan", "Chair", "Duvet", "Lamp", "Knife Set", "Table", "Rug", "Vase"],
    medianPrice: 60,
    returnRate: 0.06,
    returnReasons: ["Damaged in transit", "Changed mind", "Not as described"],
  },
  {
    name: "Grocery",
    subcategories: ["Snacks", "Beverages", "Pantry", "Fresh"],
    brands: ["Green Acre", "Daily Crumb", "Brookside", "Sunpress"],
    nouns: ["Crisps", "Coffee", "Pasta", "Juice", "Granola", "Olive Oil", "Tea", "Cookies"],
    medianPrice: 4.5,
    returnRate: 0.015,
    returnReasons: ["Expired", "Damaged in transit"],
  },
  {
    name: "Toys",
    subcategories: ["Games", "Building Sets", "Dolls", "Outdoor Toys"],
    brands: ["Playwise", "Brickton", "Moonbeam", "Wildwood"],
    nouns: ["Board Game", "Puzzle", "Building Kit", "Doll", "Kite", "Robot", "Plush", "Ball"],
    medianPrice: 25,
    returnRate: 0.08,
    returnReasons: ["Defective", "Changed mind", "Duplicate gift"],
  },
  {
    name: "Sports",
    subcategories: ["Fitness", "Cycling", "Camping", "Team Sports"],
    brands: ["Peakform", "Trailhead", "Spoke & Chain", "Rally"],
    nouns: [
      "Yoga Mat",
      "Helmet",
      "Tent",
      "Dumbbells",
      "Football",
      "Backpack",
      "Bike Light",
      "Racket",
    ],
    medianPrice: 55,
    returnRate: 0.09,
    returnReasons: ["Wrong size", "Defective", "Changed mind"],
  },
  {
    name: "Beauty",
    subcategories: ["Skincare", "Makeup", "Haircare", "Fragrance"],
    brands: ["Lumière", "Dewdrop", "Saffron & Sage", "Halo"],
    nouns: [
      "Serum",
      "Lipstick",
      "Shampoo",
      "Perfume",
      "Moisturiser",
      "Mascara",
      "Conditioner",
      "Cleanser",
    ],
    medianPrice: 22,
    returnRate: 0.04,
    returnReasons: ["Allergic reaction", "Changed mind", "Damaged in transit"],
  },
];

const ADJECTIVES = [
  "Classic",
  "Pro",
  "Lite",
  "Max",
  "Eco",
  "Urban",
  "Prime",
  "Essential",
  "Deluxe",
  "Mini",
];

type City = { country: string; region: string; city: string; postalBase: number };

const CITIES: City[] = [
  { country: "United Kingdom", region: "London", city: "London", postalBase: 10000 },
  { country: "United Kingdom", region: "North West", city: "Manchester", postalBase: 11000 },
  { country: "United Kingdom", region: "North West", city: "Liverpool", postalBase: 12000 },
  { country: "United Kingdom", region: "Scotland", city: "Edinburgh", postalBase: 13000 },
  { country: "United Kingdom", region: "Scotland", city: "Glasgow", postalBase: 14000 },
  { country: "Germany", region: "Bavaria", city: "Munich", postalBase: 80000 },
  { country: "Germany", region: "Bavaria", city: "Nuremberg", postalBase: 90000 },
  { country: "Germany", region: "Berlin", city: "Berlin", postalBase: 10100 },
  { country: "Germany", region: "North Rhine-Westphalia", city: "Cologne", postalBase: 50600 },
  { country: "Germany", region: "North Rhine-Westphalia", city: "Düsseldorf", postalBase: 40200 },
  { country: "United States", region: "California", city: "Los Angeles", postalBase: 90001 },
  { country: "United States", region: "California", city: "San Francisco", postalBase: 94102 },
  { country: "United States", region: "New York", city: "New York City", postalBase: 10001 },
  { country: "United States", region: "New York", city: "Buffalo", postalBase: 14201 },
  { country: "United States", region: "Texas", city: "Austin", postalBase: 73301 },
  { country: "United States", region: "Texas", city: "Houston", postalBase: 77001 },
];

const FIRST_NAMES = [
  "Olivia",
  "Liam",
  "Emma",
  "Noah",
  "Ava",
  "Oliver",
  "Sophia",
  "Elijah",
  "Mia",
  "Lucas",
  "Amelia",
  "Mateo",
  "Harper",
  "Leon",
  "Mila",
  "Finn",
  "Hannah",
  "Arjun",
  "Zoe",
  "Kai",
  "Isla",
  "Theo",
  "Freya",
  "Yusuf",
  "Lena",
  "Omar",
  "Chloe",
  "Felix",
  "Aisha",
  "Jonas",
];
const LAST_NAMES = [
  "Smith",
  "Müller",
  "Johnson",
  "Schmidt",
  "Williams",
  "Brown",
  "Fischer",
  "Jones",
  "Garcia",
  "Weber",
  "Taylor",
  "Wagner",
  "Davies",
  "Becker",
  "Martinez",
  "Wilson",
  "Hoffmann",
  "Patel",
  "Evans",
  "Schulz",
  "Clarke",
  "Koch",
  "Nguyen",
  "Walker",
  "Richter",
  "Khan",
  "Wright",
  "Wolf",
];

const STORE_TYPES = ["Flagship", "Standard", "Standard", "Express", "Outlet"];
const SEGMENTS = ["Consumer", "Consumer", "Consumer", "Small Business", "Corporate"];
const LOYALTY = ["None", "None", "Bronze", "Silver", "Gold"];
const PROMO_TYPES = ["Seasonal sale", "Clearance", "Bundle deal", "Flash sale"];

// ---------------------------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------------------------

const money = (name: string, comment: string) => ({
  name,
  type: "DECIMAL(12,2)",
  staging: "DOUBLE",
  comment,
});

export const RETAIL_TABLES: Table[] = [
  {
    name: "dim_date",
    comment: "Calendar dimension: one row per day from 2023-01-01 to 2025-12-31.",
    primaryKey: ["date_key"],
    columns: [
      { name: "date_key", type: "INTEGER", comment: "Surrogate key in yyyymmdd form." },
      { name: "full_date", type: "DATE", comment: "Calendar date." },
      { name: "year", type: "SMALLINT", comment: "Calendar year (a number, but not a measure)." },
      { name: "quarter", type: "SMALLINT", comment: "Calendar quarter, 1-4." },
      { name: "quarter_name", type: "VARCHAR", comment: "Quarter label, e.g. Q4." },
      { name: "month", type: "SMALLINT", comment: "Month number, 1-12." },
      { name: "month_name", type: "VARCHAR", comment: "Month name, e.g. December." },
      { name: "year_month", type: "VARCHAR", comment: "Year and month label, e.g. 2024-12." },
      { name: "day_of_month", type: "SMALLINT", comment: "Day of the month, 1-31." },
      {
        name: "day_of_week",
        type: "SMALLINT",
        comment: "ISO day of week, 1 = Monday ... 7 = Sunday.",
      },
      { name: "day_name", type: "VARCHAR", comment: "Weekday name, e.g. Saturday." },
      { name: "iso_week", type: "SMALLINT", comment: "ISO week number." },
      { name: "is_weekend", type: "BOOLEAN", comment: "True on Saturdays and Sundays." },
      {
        name: "is_holiday",
        type: "BOOLEAN",
        comment: "True on New Year's Day, Christmas Day and Boxing Day.",
      },
    ],
  },
  {
    name: "dim_product",
    comment: "Product dimension with the hierarchy category > subcategory > product.",
    primaryKey: ["product_id"],
    columns: [
      { name: "product_id", type: "INTEGER", comment: "Product surrogate key." },
      { name: "sku", type: "VARCHAR", comment: "Stock keeping unit code." },
      { name: "product_name", type: "VARCHAR", comment: "Product display name." },
      { name: "brand", type: "VARCHAR", comment: "Brand name." },
      {
        name: "subcategory",
        type: "VARCHAR",
        comment: "Product subcategory (middle of the product hierarchy).",
      },
      {
        name: "category",
        type: "VARCHAR",
        comment: "Product category (top of the product hierarchy).",
      },
      money("list_price", "Current list price per unit. Not additive: average it, do not sum it."),
      money("unit_cost", "Cost to the business per unit. Not additive."),
      {
        name: "launched_on",
        type: "DATE",
        staging: "VARCHAR",
        comment: "Date the product was launched.",
      },
    ],
  },
  {
    name: "dim_store",
    comment: "Store dimension with the hierarchy country > region > city > store.",
    primaryKey: ["store_id"],
    columns: [
      { name: "store_id", type: "INTEGER", comment: "Store surrogate key." },
      { name: "store_name", type: "VARCHAR", comment: "Store display name." },
      {
        name: "store_type",
        type: "VARCHAR",
        comment: "Format: Flagship, Standard, Express or Outlet.",
      },
      { name: "city", type: "VARCHAR", comment: "City the store is in." },
      { name: "region", type: "VARCHAR", comment: "Region or state the store is in." },
      { name: "country", type: "VARCHAR", comment: "Country the store is in." },
      { name: "square_meters", type: "INTEGER", comment: "Selling floor area in square metres." },
      {
        name: "opened_year",
        type: "SMALLINT",
        comment: "Year the store opened (a number, but not a measure).",
      },
    ],
  },
  {
    name: "dim_customer",
    comment: "Customer dimension.",
    primaryKey: ["customer_id"],
    columns: [
      { name: "customer_id", type: "INTEGER", comment: "Customer surrogate key." },
      { name: "first_name", type: "VARCHAR", comment: "Given name." },
      { name: "last_name", type: "VARCHAR", comment: "Family name." },
      { name: "email", type: "VARCHAR", comment: "Contact email address (synthetic)." },
      {
        name: "segment",
        type: "VARCHAR",
        comment: "Customer segment: Consumer, Small Business or Corporate.",
      },
      { name: "loyalty_tier", type: "VARCHAR", comment: "Loyalty programme tier." },
      {
        name: "birth_year",
        type: "SMALLINT",
        comment: "Year of birth (a number, but not a measure).",
      },
      {
        name: "postal_code",
        type: "INTEGER",
        comment: "Postal code (numeric code, not a measure).",
      },
      { name: "city", type: "VARCHAR", comment: "Home city." },
      { name: "region", type: "VARCHAR", comment: "Home region or state." },
      { name: "country", type: "VARCHAR", comment: "Home country." },
      {
        name: "signup_date",
        type: "DATE",
        staging: "VARCHAR",
        comment: "Date the customer first registered.",
      },
    ],
  },
  {
    name: "dim_promotion",
    comment: "Promotions. promotion_id 0 means no promotion applied.",
    primaryKey: ["promotion_id"],
    columns: [
      {
        name: "promotion_id",
        type: "INTEGER",
        comment: "Promotion surrogate key; 0 = no promotion.",
      },
      { name: "promotion_name", type: "VARCHAR", comment: "Promotion display name." },
      { name: "promotion_type", type: "VARCHAR", comment: "Kind of promotion." },
      { name: "category", type: "VARCHAR", comment: "Product category the promotion applies to." },
      {
        name: "discount_pct",
        type: "DECIMAL(5,2)",
        staging: "DOUBLE",
        comment: "Discount percentage applied to list price.",
      },
      {
        name: "start_date",
        type: "DATE",
        staging: "VARCHAR",
        comment: "First day of the promotion.",
      },
      { name: "end_date", type: "DATE", staging: "VARCHAR", comment: "Last day of the promotion." },
    ],
  },
  {
    name: "sales",
    comment: "Sales fact at order-line grain.",
    primaryKey: ["sales_line_id"],
    columns: [
      { name: "sales_line_id", type: "INTEGER", comment: "Order line surrogate key." },
      {
        name: "order_id",
        type: "INTEGER",
        comment: "Order identifier; several lines share one order.",
      },
      { name: "line_number", type: "SMALLINT", comment: "Line number within the order." },
      {
        name: "date_key",
        type: "INTEGER",
        comment: "Order date.",
        references: { table: "dim_date", column: "date_key" },
      },
      {
        name: "customer_id",
        type: "INTEGER",
        comment: "Purchasing customer.",
        references: { table: "dim_customer", column: "customer_id" },
      },
      {
        name: "product_id",
        type: "INTEGER",
        comment: "Product sold.",
        references: { table: "dim_product", column: "product_id" },
      },
      {
        name: "store_id",
        type: "INTEGER",
        comment: "Selling store.",
        references: { table: "dim_store", column: "store_id" },
      },
      {
        name: "promotion_id",
        type: "INTEGER",
        comment: "Promotion applied (0 = none).",
        references: { table: "dim_promotion", column: "promotion_id" },
      },
      { name: "quantity", type: "INTEGER", comment: "Units sold." },
      money(
        "unit_price",
        "Price per unit at time of sale. Not additive: average it, do not sum it.",
      ),
      money("gross_amount", "quantity x unit_price before discount."),
      money("discount_amount", "Discount given on the line."),
      money("net_amount", "Revenue after discount (gross_amount - discount_amount)."),
      money("cost_amount", "Cost of goods sold for the line."),
    ],
  },
  {
    name: "returns",
    comment: "Returns fact at return-line grain; each return refers to one sales line.",
    primaryKey: ["return_line_id"],
    columns: [
      { name: "return_line_id", type: "INTEGER", comment: "Return line surrogate key." },
      {
        name: "sales_line_id",
        type: "INTEGER",
        comment: "The sales line being returned.",
        references: { table: "sales", column: "sales_line_id" },
      },
      {
        name: "date_key",
        type: "INTEGER",
        comment: "Return date.",
        references: { table: "dim_date", column: "date_key" },
      },
      {
        name: "customer_id",
        type: "INTEGER",
        comment: "Returning customer.",
        references: { table: "dim_customer", column: "customer_id" },
      },
      {
        name: "product_id",
        type: "INTEGER",
        comment: "Product returned.",
        references: { table: "dim_product", column: "product_id" },
      },
      {
        name: "store_id",
        type: "INTEGER",
        comment: "Store the return was processed at.",
        references: { table: "dim_store", column: "store_id" },
      },
      { name: "return_quantity", type: "INTEGER", comment: "Units returned." },
      money("refund_amount", "Amount refunded."),
      { name: "return_reason", type: "VARCHAR", comment: "Reason given for the return." },
    ],
  },
  {
    name: "inventory_snapshots",
    comment: "Inventory fact: stock position per product and store, taken weekly on Sundays.",
    primaryKey: ["date_key", "product_id", "store_id"],
    columns: [
      {
        name: "date_key",
        type: "INTEGER",
        comment: "Snapshot date (always a Sunday).",
        references: { table: "dim_date", column: "date_key" },
      },
      {
        name: "product_id",
        type: "INTEGER",
        comment: "Product.",
        references: { table: "dim_product", column: "product_id" },
      },
      {
        name: "store_id",
        type: "INTEGER",
        comment: "Store.",
        references: { table: "dim_store", column: "store_id" },
      },
      {
        name: "on_hand_qty",
        type: "INTEGER",
        comment: "Units on hand. Semi-additive: sum across products/stores, not across dates.",
      },
      {
        name: "on_order_qty",
        type: "INTEGER",
        comment: "Units on order from suppliers. Semi-additive like on_hand_qty.",
      },
    ],
  },
];

const tableByName = (n: string) => RETAIL_TABLES.find((t) => t.name === n) as Table;

// ---------------------------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------------------------

const round2 = (x: number) => Math.round(x * 100) / 100;
const isoDate = (epochSeconds: number) => new Date(epochSeconds * 1000).toISOString().slice(0, 10);

type Product = { id: number; category: number; listPrice: number; unitCost: number };

/** What the web analytics generator needs from retail, so keys line up. */
export type RetailContext = {
  days: Day[];
  customerCount: number;
  productCount: number;
  productPopularity: WeightedSampler;
};

export async function generateRetail(
  con: DuckDBConnection,
  seed: string,
  p: ScaleParams,
): Promise<RetailContext> {
  await createTables(con, RETAIL_TABLES);
  const days = buildDays();

  // dim_date: fully determined by the date range, so built in SQL.
  await con.run(`
    INSERT INTO dim_date
    SELECT
      CAST(strftime(d, '%Y%m%d') AS INTEGER),
      CAST(d AS DATE),
      year(d), quarter(d), 'Q' || quarter(d), month(d), monthname(d), strftime(d, '%Y-%m'),
      day(d), isodow(d), dayname(d), weekofyear(d), isodow(d) >= 6,
      strftime(d, '%m-%d') IN ('01-01', '12-25', '12-26')
    FROM range(DATE '${START_DATE}', DATE '${END_DATE}' + INTERVAL 1 DAY, INTERVAL 1 DAY) t(d)
    ORDER BY 1`);

  // --- products ---
  const prodRng = new Rng(seed, "dim_product");
  const products: Product[] = [];
  const productWriter = await TableWriter.open(con, tableByName("dim_product"));
  const productNames = new Map<string, number>();
  for (let id = 1; id <= p.products; id++) {
    const ci = (id - 1) % CATEGORIES.length;
    const cat = CATEGORIES[ci] as Category;
    const sub = prodRng.pick(cat.subcategories);
    const brand = prodRng.pick(cat.brands);
    const baseName = `${brand} ${prodRng.pick(ADJECTIVES)} ${prodRng.pick(cat.nouns)}`;
    // Product names are unique, as in a real catalogue: repeats get a model number.
    const seen = (productNames.get(baseName) ?? 0) + 1;
    productNames.set(baseName, seen);
    const name = seen === 1 ? baseName : `${baseName} ${seen}`;
    const listPrice = round2(Math.max(0.99, cat.medianPrice * Math.exp(prodRng.normal(0, 0.5))));
    const unitCost = round2(listPrice * (0.45 + prodRng.next() * 0.25));
    const launchDay = prodRng.int(-1500, 600);
    products.push({ id, category: ci, listPrice, unitCost });
    productWriter.row(
      id,
      `${cat.name.slice(0, 3).toUpperCase()}-${String(id).padStart(5, "0")}`,
      name,
      brand,
      sub,
      cat.name,
      listPrice,
      unitCost,
      isoDate((days[0] as Day).epochSeconds + launchDay * 86400),
    );
  }
  await productWriter.publish();

  // Long-tail popularity: Zipf over a shuffled ranking.
  const ranking = shuffled(
    prodRng,
    products.map((x) => x.id - 1),
  );
  const zipf = zipfWeights(products.length, 1.15);
  const popularity = new Float64Array(products.length);
  ranking.forEach((pi, rank) => {
    popularity[pi] = zipf[rank] as number;
  });
  const productPopularity = new WeightedSampler(popularity);
  const byCategory = CATEGORIES.map((_, ci) => products.filter((x) => x.category === ci));
  const categorySamplers = byCategory.map(
    (list) => new WeightedSampler(list.map((x) => popularity[x.id - 1] as number)),
  );
  const categoryWeight = byCategory.map((list) =>
    list.reduce((s, x) => s + (popularity[x.id - 1] as number), 0),
  );

  // --- stores ---
  const storeRng = new Rng(seed, "dim_store");
  const regions = [...new Set(CITIES.map((c) => c.region))];
  const regionFactor = new Map(regions.map((r) => [r, 0.6 + storeRng.next() * 0.9]));
  const cityOrder = shuffled(storeRng, CITIES);
  const stores: { id: number; city: City; factor: number }[] = [];
  const storeWriter = await TableWriter.open(con, tableByName("dim_store"));
  const perCity = new Map<string, number>();
  for (let id = 1; id <= p.stores; id++) {
    const city = cityOrder[(id - 1) % cityOrder.length] as City;
    const n = (perCity.get(city.city) ?? 0) + 1;
    perCity.set(city.city, n);
    const type = storeRng.pick(STORE_TYPES);
    const size = type === "Flagship" ? 1.8 : type === "Express" ? 0.5 : type === "Outlet" ? 0.8 : 1;
    const factor =
      (regionFactor.get(city.region) as number) * size * (0.85 + storeRng.next() * 0.3);
    stores.push({ id, city, factor });
    storeWriter.row(
      id,
      `QuackMart ${city.city}${n > 1 ? ` ${n}` : ""}`,
      type,
      city.city,
      city.region,
      city.country,
      Math.round(size * storeRng.int(900, 2200)),
      storeRng.int(1998, 2022),
    );
  }
  await storeWriter.publish();
  const meanStoreFactor = stores.reduce((s, x) => s + x.factor, 0) / stores.length;

  // --- customers (regional pools so most shopping happens near home) ---
  const custRng = new Rng(seed, "dim_customer");
  const storeCities = [...new Set(stores.map((s) => s.city))];
  const customerWriter = await TableWriter.open(con, tableByName("dim_customer"));
  const customersByRegion = new Map<string, number[]>();
  for (let id = 1; id <= p.customers; id++) {
    const city = custRng.pick(storeCities);
    const first = custRng.pick(FIRST_NAMES);
    const last = custRng.pick(LAST_NAMES);
    const list = customersByRegion.get(city.region) ?? [];
    list.push(id);
    customersByRegion.set(city.region, list);
    customerWriter.row(
      id,
      first,
      last,
      `${first}.${last}.${id}@example.com`
        .toLowerCase()
        .normalize("NFD")
        .replace(/[^\w.@-]/g, ""),
      custRng.pick(SEGMENTS),
      custRng.pick(LOYALTY),
      custRng.int(1945, 2006),
      city.postalBase + custRng.int(0, 899),
      city.city,
      city.region,
      city.country,
      isoDate((days[0] as Day).epochSeconds + custRng.int(-2000, days.length - 30) * 86400),
    );
  }
  await customerWriter.publish();

  // --- promotions: a few per category per year ---
  const promoRng = new Rng(seed, "dim_promotion");
  const promoWriter = await TableWriter.open(con, tableByName("dim_promotion"));
  promoWriter.row(0, "No promotion", "None", null, 0, null, null);
  // activePromo[dayIndex * nCat + category] = promotion id (0 = none)
  const nCat = CATEGORIES.length;
  const activePromo = new Int32Array(days.length * nCat);
  const promoDiscount = [0];
  let promoId = 0;
  const years = [...new Set(days.map((d) => d.year))];
  for (const year of years) {
    const yearDays = days.filter((d) => d.year === year);
    for (let ci = 0; ci < nCat; ci++) {
      for (let k = 0; k < 4; k++) {
        const len = promoRng.int(7, 21);
        const start = yearDays[promoRng.int(0, yearDays.length - len - 1)] as Day;
        const end = days[start.index + len - 1] as Day;
        const type = promoRng.pick(PROMO_TYPES);
        const discount = promoRng.int(10, 30);
        promoId++;
        promoDiscount[promoId] = discount / 100;
        // Where promotions overlap, the earlier one wins on those days.
        for (let i = start.index; i <= end.index; i++) {
          if (activePromo[i * nCat + ci] === 0) activePromo[i * nCat + ci] = promoId;
        }
        const cat = CATEGORIES[ci] as Category;
        promoWriter.row(
          promoId,
          `${cat.name} ${type} ${year}-${String(k + 1).padStart(2, "0")}`,
          type,
          cat.name,
          discount,
          isoDate(start.epochSeconds),
          isoDate(end.epochSeconds),
        );
      }
    }
  }
  await promoWriter.publish();

  // --- sales + returns ---
  const salesRng = new Rng(seed, "sales");
  const returnsRng = new Rng(seed, "returns");
  const salesWriter = await TableWriter.open(con, tableByName("sales"));
  const returnsWriter = await TableWriter.open(con, tableByName("returns"));
  const totalDemand = days.reduce((s, d) => s + demandFactor(d), 0);
  const AVG_LINES = 2.5;
  const ordersPerUnitDemand = p.salesLines / AVG_LINES / totalDemand;
  const PROMO_LIFT = 1.8;
  const lastDay = days.length - 1;
  let lineId = 0;
  let orderId = 0;
  let returnId = 0;
  const dayCatWeights = new Float64Array(nCat);

  for (const day of days) {
    const demand = demandFactor(day);
    let totalW = 0;
    for (let ci = 0; ci < nCat; ci++) {
      const promoted = activePromo[day.index * nCat + ci] !== 0;
      const w = (categoryWeight[ci] as number) * (promoted ? PROMO_LIFT : 1);
      dayCatWeights[ci] = w;
      totalW += w;
    }
    for (const store of stores) {
      const lambda =
        (ordersPerUnitDemand * demand * (store.factor / meanStoreFactor)) / stores.length;
      const orders = salesRng.poisson(lambda);
      const localPool = customersByRegion.get(store.city.region);
      for (let o = 0; o < orders; o++) {
        orderId++;
        const customer =
          localPool && localPool.length > 0 && salesRng.chance(0.85)
            ? (localPool[salesRng.int(0, localPool.length - 1)] as number)
            : salesRng.int(1, p.customers);
        const lines = 1 + Math.min(5, salesRng.poisson(AVG_LINES - 1));
        for (let ln = 1; ln <= lines; ln++) {
          // Category (promotion-lifted), then product within category by popularity.
          let x = salesRng.next() * totalW;
          let ci = 0;
          while (ci < nCat - 1 && x >= (dayCatWeights[ci] as number)) {
            x -= dayCatWeights[ci] as number;
            ci++;
          }
          const list = byCategory[ci] as Product[];
          const product = list[
            (categorySamplers[ci] as WeightedSampler).sample(salesRng)
          ] as Product;
          const promo = activePromo[day.index * nCat + ci] as number;
          const qty = 1 + salesRng.poisson(promo ? 0.9 : 0.5);
          const gross = round2(product.listPrice * qty);
          const discount = promo ? round2(gross * (promoDiscount[promo] as number)) : 0;
          const net = round2(gross - discount);
          lineId++;
          salesWriter.row(
            lineId,
            orderId,
            ln,
            day.key,
            customer,
            product.id,
            store.id,
            promo,
            qty,
            product.listPrice,
            gross,
            discount,
            net,
            round2(product.unitCost * qty),
          );

          const cat = CATEGORIES[ci] as Category;
          if (returnsRng.chance(cat.returnRate)) {
            const retDay = day.index + returnsRng.int(1, 30);
            if (retDay <= lastDay) {
              const rq = returnsRng.int(1, qty);
              returnId++;
              returnsWriter.row(
                returnId,
                lineId,
                (days[retDay] as Day).key,
                customer,
                product.id,
                store.id,
                rq,
                round2((net * rq) / qty),
                returnsRng.pick(cat.returnReasons),
              );
            }
          }
        }
      }
    }
  }
  await salesWriter.publish();
  await returnsWriter.publish();

  // --- weekly inventory snapshots ---
  const invRng = new Rng(seed, "inventory_snapshots");
  const invWriter = await TableWriter.open(con, tableByName("inventory_snapshots"));
  const maxPop = Math.max(...popularity);
  for (const day of days) {
    if (day.isoDow !== 7) continue;
    const season = demandFactor(day);
    for (const store of stores) {
      for (const product of products) {
        const base = 5 + 120 * ((popularity[product.id - 1] as number) / maxPop) * store.factor;
        const onHand = Math.max(
          0,
          Math.round((base * (0.6 + invRng.next() * 0.8)) / Math.sqrt(season)),
        );
        const onOrder = invRng.chance(0.3) ? invRng.int(5, Math.max(6, Math.round(base))) : 0;
        invWriter.row(day.key, product.id, store.id, onHand, onOrder);
      }
    }
  }
  await invWriter.publish();

  return { days, customerCount: p.customers, productCount: p.products, productPopularity };
}
