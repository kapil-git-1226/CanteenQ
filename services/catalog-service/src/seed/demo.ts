/**
 * Demo catalog for local development: one outlet (`main-canteen`, matching auth's seeded staff
 * outlet), four categories, about twenty Indian food items. Idempotent: existing outlet/items are
 * left untouched. Refuses to run in production. Image URLs are deterministic placeholders
 * (picsum.photos), not licensed food photography — see README "Known limitations".
 */
import { OUTLET_MAIN_ID } from '@canteenq/contracts';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ensureIndexes } from '../db/indexes.js';
import { MenuItemModel } from '../models/menu-item.model.js';
import { OutletModel } from '../models/outlet.model.js';

const env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    MONGODB_URI: z.string().startsWith('mongodb'),
  })
  .parse(process.env);

if (env.NODE_ENV === 'production') {
  process.stderr.write('seed:demo refuses to run when NODE_ENV=production\n');
  process.exit(1);
}

interface DemoItem {
  name: string;
  category: 'Breakfast' | 'Main Course' | 'Snacks' | 'Beverages';
  pricePaise: number;
  isVeg: boolean;
  prepTimeMins: number;
  dailyStockLimit: number | null;
  description: string;
}

const placeholderImage = (seed: string) => `https://picsum.photos/seed/canteenq-${seed}/480/320`;

export const DEMO_ITEMS: DemoItem[] = [
  {
    name: 'Masala Dosa',
    category: 'Breakfast',
    pricePaise: 6000,
    isVeg: true,
    prepTimeMins: 12,
    dailyStockLimit: 40,
    description: 'Crisp rice crepe with spiced potato filling.',
  },
  {
    name: 'Idli Sambar (2 pc)',
    category: 'Breakfast',
    pricePaise: 4000,
    isVeg: true,
    prepTimeMins: 8,
    dailyStockLimit: 60,
    description: 'Steamed rice cakes with lentil sambar.',
  },
  {
    name: 'Poha',
    category: 'Breakfast',
    pricePaise: 3500,
    isVeg: true,
    prepTimeMins: 7,
    dailyStockLimit: 50,
    description: 'Flattened rice tempered with mustard and peanuts.',
  },
  {
    name: 'Upma',
    category: 'Breakfast',
    pricePaise: 3500,
    isVeg: true,
    prepTimeMins: 7,
    dailyStockLimit: 50,
    description: 'Semolina porridge with vegetables.',
  },
  {
    name: 'Aloo Paratha',
    category: 'Breakfast',
    pricePaise: 5000,
    isVeg: true,
    prepTimeMins: 10,
    dailyStockLimit: 30,
    description: 'Stuffed flatbread with spiced potato.',
  },
  {
    name: 'Veg Thali',
    category: 'Main Course',
    pricePaise: 9000,
    isVeg: true,
    prepTimeMins: 15,
    dailyStockLimit: 40,
    description: 'Dal, sabzi, rice, roti and salad.',
  },
  {
    name: 'Rajma Chawal',
    category: 'Main Course',
    pricePaise: 7000,
    isVeg: true,
    prepTimeMins: 15,
    dailyStockLimit: 35,
    description: 'Kidney bean curry with steamed rice.',
  },
  {
    name: 'Chole Kulche',
    category: 'Main Course',
    pricePaise: 7000,
    isVeg: true,
    prepTimeMins: 12,
    dailyStockLimit: 35,
    description: 'Spiced chickpea curry with fried bread.',
  },
  {
    name: 'Paneer Butter Masala + Rice',
    category: 'Main Course',
    pricePaise: 9500,
    isVeg: true,
    prepTimeMins: 15,
    dailyStockLimit: 30,
    description: 'Cottage cheese in a buttery tomato gravy.',
  },
  {
    name: 'Veg Biryani',
    category: 'Main Course',
    pricePaise: 8000,
    isVeg: true,
    prepTimeMins: 18,
    dailyStockLimit: 30,
    description: 'Fragrant rice layered with spiced vegetables.',
  },
  {
    name: 'Egg Curry + Rice',
    category: 'Main Course',
    pricePaise: 8500,
    isVeg: false,
    prepTimeMins: 15,
    dailyStockLimit: 25,
    description: 'Boiled eggs in a spiced onion-tomato gravy.',
  },
  {
    name: 'Chicken Curry + Rice',
    category: 'Main Course',
    pricePaise: 11000,
    isVeg: false,
    prepTimeMins: 20,
    dailyStockLimit: 25,
    description: 'Home-style chicken curry with steamed rice.',
  },
  {
    name: 'Samosa (2 pc)',
    category: 'Snacks',
    pricePaise: 2500,
    isVeg: true,
    prepTimeMins: 5,
    dailyStockLimit: 60,
    description: 'Crisp pastry filled with spiced potato.',
  },
  {
    name: 'Vada Pav',
    category: 'Snacks',
    pricePaise: 3000,
    isVeg: true,
    prepTimeMins: 6,
    dailyStockLimit: 50,
    description: 'Spiced potato fritter in a soft bun.',
  },
  {
    name: 'Pav Bhaji',
    category: 'Snacks',
    pricePaise: 5500,
    isVeg: true,
    prepTimeMins: 10,
    dailyStockLimit: 35,
    description: 'Mashed mixed-vegetable curry with buttered bread.',
  },
  {
    name: 'Veg Sandwich',
    category: 'Snacks',
    pricePaise: 4000,
    isVeg: true,
    prepTimeMins: 6,
    dailyStockLimit: 40,
    description: 'Grilled sandwich with vegetables and chutney.',
  },
  {
    name: 'Chicken Roll',
    category: 'Snacks',
    pricePaise: 6500,
    isVeg: false,
    prepTimeMins: 10,
    dailyStockLimit: 25,
    description: 'Spiced chicken wrapped in a flaky paratha.',
  },
  {
    name: 'Masala Chai',
    category: 'Beverages',
    pricePaise: 1500,
    isVeg: true,
    prepTimeMins: 5,
    dailyStockLimit: null,
    description: 'Spiced milk tea.',
  },
  {
    name: 'Filter Coffee',
    category: 'Beverages',
    pricePaise: 1800,
    isVeg: true,
    prepTimeMins: 5,
    dailyStockLimit: null,
    description: 'South Indian decoction coffee.',
  },
  {
    name: 'Lassi',
    category: 'Beverages',
    pricePaise: 3000,
    isVeg: true,
    prepTimeMins: 4,
    dailyStockLimit: null,
    description: 'Chilled sweetened yoghurt drink.',
  },
  {
    name: 'Lemon Soda',
    category: 'Beverages',
    pricePaise: 2000,
    isVeg: true,
    prepTimeMins: 3,
    dailyStockLimit: null,
    description: 'Fresh lime with soda.',
  },
];

async function main(): Promise<void> {
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  try {
    await ensureIndexes();

    const outletExisting = await OutletModel.findById(OUTLET_MAIN_ID).lean();
    if (!outletExisting) {
      await OutletModel.create({
        _id: OUTLET_MAIN_ID,
        name: 'Main Canteen',
        location: 'Campus Block A, Ground Floor',
        timezone: 'Asia/Kolkata',
        openTime: '08:00',
        closeTime: '20:00',
        active: true,
        configVersion: 1,
      });
      process.stdout.write(`created outlet ${OUTLET_MAIN_ID}\n`);
    } else {
      process.stdout.write(`exists  outlet ${OUTLET_MAIN_ID}\n`);
    }

    for (const item of DEMO_ITEMS) {
      const res = await MenuItemModel.updateOne(
        { outletId: OUTLET_MAIN_ID, name: item.name },
        {
          $setOnInsert: {
            outletId: OUTLET_MAIN_ID,
            name: item.name,
            description: item.description,
            category: item.category,
            imageUrl: placeholderImage(item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')),
            pricePaise: item.pricePaise,
            isVeg: item.isVeg,
            isAvailable: true,
            isDeleted: false,
            dailyStockLimit: item.dailyStockLimit,
            prepTimeMins: item.prepTimeMins,
            version: 1,
          },
        },
        { upsert: true },
      );
      process.stdout.write(
        `${res.upsertedCount ? 'created' : 'exists '} item ${item.category.padEnd(12)} ${item.name}\n`,
      );
    }
    process.stdout.write('seed:demo complete (demo data only)\n');
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`seed:demo failed: ${(err as Error).message}\n`);
  process.exit(1);
});
