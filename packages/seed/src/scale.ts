export type Scale = "small" | "medium" | "large";

export type ScaleParams = {
  customers: number;
  products: number;
  stores: number;
  salesLines: number;
  webSessions: number;
};

export const SCALES: Record<Scale, ScaleParams> = {
  small: { customers: 2_000, products: 120, stores: 6, salesLines: 40_000, webSessions: 8_000 },
  medium: {
    customers: 25_000,
    products: 800,
    stores: 20,
    salesLines: 1_000_000,
    webSessions: 150_000,
  },
  large: {
    customers: 120_000,
    products: 2_500,
    stores: 50,
    salesLines: 10_000_000,
    webSessions: 1_500_000,
  },
};

/** Inclusive bounds on retail.sales row counts the spec promises per scale. */
export const SALES_BOUNDS: Record<Scale, [number, number]> = {
  small: [10_000, 100_000],
  medium: [800_000, 1_200_000],
  large: [8_000_000, 12_000_000],
};
