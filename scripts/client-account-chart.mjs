// The accounts the Client Account company (owners' money) needs on top of the Client account template (K), and how
// every account number of the old Property Manager workbook maps onto the new chart. Used by
// import-property-manager.mjs. Names keep the wording of the workbook so the owners' reports read the same.

// subgroup: 11 Revenue, 12 Other income, 22 Direct services (cost of sales), 32 Premises and utilities, 33 Vehicles,
// 34 Professional and administrative, 35 Taxes, 37 Other expenses.
export const NEW_ACCOUNTS = [
  { no: 1114, name: "Rental income (owners' properties)", subgroup: 11 },
  { no: 2204, name: "Consumables", subgroup: 22 },
  { no: 2211, name: "Guest services", subgroup: 22 },
  { no: 2212, name: "Professional services and works", subgroup: 22 },
  { no: 2213, name: "Credits received from suppliers", subgroup: 22 },
  { no: 2214, name: "Holiday-let (AL) insurance", subgroup: 22 },
  { no: 3211, name: "Electricity", subgroup: 32 },
  { no: 3212, name: "Water", subgroup: 32 },
  { no: 3213, name: "Telephone and internet", subgroup: 32 },
  { no: 3214, name: "Satellite TV", subgroup: 32 },
  { no: 3215, name: "Gas", subgroup: 32 },
  { no: 3216, name: "Cleaning and laundry", subgroup: 32 },
  { no: 3217, name: "Linens and household items", subgroup: 32 },
  { no: 3218, name: "Pool services", subgroup: 32 },
  { no: 3219, name: "Gardening", subgroup: 32 },
  { no: 3220, name: "Maintenance and repairs", subgroup: 32 },
  { no: 3221, name: "Condominium fees and rates", subgroup: 32 },
  { no: 3222, name: "Furniture, appliances and equipment", subgroup: 32 },
  { no: 3301, name: "Fuel", subgroup: 33 },
  { no: 3302, name: "Vehicle expenses and servicing", subgroup: 33 },
  { no: 3304, name: "Insurance: vehicles", subgroup: 33 },
  { no: 3405, name: "Advertising and marketing", subgroup: 34 },
  { no: 3406, name: "Commissions paid to agents", subgroup: 34 },
  { no: 3410, name: "Property management fees (Casas Algarve)", subgroup: 34 },
  { no: 3411, name: "Rental commissions", subgroup: 34 },
  { no: 3415, name: "Insurance: building and contents", subgroup: 34 },
  { no: 3416, name: "Insurance: public liability", subgroup: 34 },
  { no: 3419, name: "Uncategorized expenses (to be classified)", subgroup: 34 },
  { no: 3510, name: "Owners' taxes paid (IRS, land tax, withholding)", subgroup: 35 },
  { no: 3709, name: "Other finance charges and stamp duty", subgroup: 37 },
  { no: 4101, name: "Petty cash", subgroup: 41, role: "petty_cash" },
];

// Old workbook account number -> new account number. Accounts that already exist in the K chart keep their number.
export const ACCOUNT_MAP = {
  // income
  2000: 1114, // Rental Income
  2020: 1113, // Credits/Discounts Allowed
  2030: 1202, // Other Income
  // direct costs
  2110: 2211, // Guest Services
  2130: 2212, // Professional Services
  2140: 2204, // Consumables
  2150: 2213, // Credits Received
  2160: 2214, // AL Insurance
  // operating costs
  2100: 3405, // Advertising
  2200: 3211, // Electricity
  2210: 3212, // Water
  2220: 3213, // Telephone & Internet
  2230: 3214, // Satelite TV
  2240: 3215, // Gas
  2250: 3406, // Commissions Paid
  2300: 3216, // Cleaning & Laundry
  2310: 3217, // Linens & Others
  2400: 3218, // Pool Services
  2410: 3219, // Gardening
  2420: 3220, // Maintenance & Repairs
  2500: 3415, // Building & Contents Insurance
  2510: 3304, // Auto Insurance
  2520: 3416, // Public Liability
  2600: 3302, // Automotive Expenses
  2650: 3301, // Fuel & Petrol
  2700: 3401, // Accounting Fees
  2710: 3401, // Legal Fees
  2720: 3401, // Other Professionals
  2800: 3410, // Property Management
  2810: 3411, // Rental Commissions
  2900: 3221, // Condominium & Rates
  2950: 3419, // Uncategorized Expenses
  2970: 3408, // Bank Fees
  2980: 3709, // Finance Charges
  3100: 3510, // Income Tax Expenses (the owners' IRS, land tax, withholding)
  330: 3222, // Equipment
  // wrongly typed in the workbook (a bank account number used as an expense account): kept visible for the owner to classify
  103: 3220, // the one line is a pool pump repair (EXP-2833, 1 Aug 2023): Maintenance and repairs, as Tony decided
  119: 3419,
};

export const CLIENT_MONEY = 6402; // Client money held for owners
export const TRANSFERS = 4106; // transfers between our own accounts (clearing)
export const PETTY_CASH = 4101;
export const AP = 6101;
export const RETAINED = 8202;
