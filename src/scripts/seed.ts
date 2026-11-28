/**
 * Seeds the service catalog, the built-in and default roles, and sample service
 * providers, and builds all indexes. Safe to re-run (everything is upserted).
 *   npm run seed            # catalog + roles + providers
 *   npm run seed -- --demo  # also adds sample customer requests (only if there are none)
 */
import mongoose from "mongoose";
import { connectMongo } from "../db/mongo";
import { Service } from "../models/Service";
import { Booking } from "../models/Booking";
import { Admin } from "../models/Admin";
import { Role } from "../models/Role";
import { Provider } from "../models/Provider";
import { Customer } from "../models/Customer";
import { OtpChallenge } from "../models/OtpChallenge";
import { ProviderApplication } from "../models/ProviderApplication";
import { ensureSuperAdminRole } from "../services/roles";
import { bookingReference } from "../utils/reference";
import { todayInIndia } from "../utils/time";
import { logger } from "../utils/logger";

const services = [
  { slug: "electrician", icon: "⚡", category: "home", name: { hi: "इलेक्ट्रीशियन", en: "Electrician" }, description: { hi: "पंखा, लाइट और वायरिंग का काम", en: "Fans, lights & wiring" }, price: 199, rating: 4.9, badge: { hi: "लोकप्रिय", en: "Popular" } },
  { slug: "plumber", icon: "🔧", category: "home", name: { hi: "प्लंबर", en: "Plumber" }, description: { hi: "नल, पाइप और पानी की टंकी", en: "Taps, pipes & water tanks" }, price: 199, rating: 4.8 },
  { slug: "carpenter", icon: "🪚", category: "home", name: { hi: "बढ़ई", en: "Carpenter" }, description: { hi: "दरवाज़े, खिड़की और फर्नीचर", en: "Doors, windows & furniture" }, price: 249, rating: 4.8 },
  { slug: "painter", icon: "🖌️", category: "building", name: { hi: "पेंटर", en: "Painter" }, description: { hi: "घर की रंगाई और पुताई", en: "Painting for your home" }, price: 499, rating: 4.7 },
  { slug: "labour", icon: "🧱", category: "daily", name: { hi: "दिहाड़ी मज़दूर", en: "Daily wage worker" }, description: { hi: "निर्माण और घर के काम के लिए", en: "For building & household work" }, price: 599, rating: 4.9, badge: { hi: "आज उपलब्ध", en: "Available today" } },
  { slug: "cook", icon: "🍲", category: "home", name: { hi: "रसोइया", en: "Cook" }, description: { hi: "घर का खाना, आपके स्वाद में", en: "Home-style meals, your way" }, price: 299, rating: 4.9 },
  { slug: "cleaner", icon: "🧹", category: "home", name: { hi: "घर की सफ़ाई", en: "Home cleaning" }, description: { hi: "साफ़-सुथरा घर, बिना झंझट", en: "A clean home, without the fuss" }, price: 249, rating: 4.8 },
  { slug: "mason", icon: "🏠", category: "building", name: { hi: "राज मिस्त्री", en: "Mason" }, description: { hi: "ईंट, सीमेंट और मरम्मत का काम", en: "Brickwork, cement & repairs" }, price: 699, rating: 4.8 },
];

const roles = [
  {
    name: "Operations Manager",
    description: "Runs day-to-day operations: approves requests, assigns and manages providers",
    permissions: ["dashboard.view", "bookings.view", "bookings.approve", "providers.view", "providers.manage", "services.view"],
  },
  {
    name: "Support Agent",
    description: "Answers customer calls: can look up requests and providers, but not change them",
    permissions: ["dashboard.view", "bookings.view", "providers.view", "services.view"],
  },
];

/** Approximate centres of Lucknow neighbourhoods [lng, lat], for the demo providers' work locations. */
const AREA_POINTS: Record<string, [number, number]> = {
  "gomti nagar": [81.01, 26.85],
  aliganj: [80.942, 26.892],
  hazratganj: [80.946, 26.85],
  alambagh: [80.902, 26.813],
  "indira nagar": [80.999, 26.879],
  chinhat: [81.057, 26.877],
};

const providers = [
  { name: "Ramlal Verma", phone: "9811000001", services: ["electrician"], localities: ["gomti nagar", "indira nagar"], experienceYears: 12, rating: 4.9 },
  { name: "Suresh Yadav", phone: "9811000002", services: ["electrician", "plumber"], localities: ["aliganj", "kapoorthala"], experienceYears: 8, rating: 4.7 },
  { name: "Mohd. Irfan", phone: "9811000003", services: ["plumber"], localities: ["hazratganj", "aminabad", "lucknow"], experienceYears: 10, rating: 4.8 },
  { name: "Rajesh Vishwakarma", phone: "9811000004", services: ["carpenter"], localities: ["gomti nagar", "chinhat"], experienceYears: 15, rating: 4.9 },
  { name: "Anil Kumar", phone: "9811000005", services: ["painter", "mason"], localities: ["alambagh", "charbagh"], experienceYears: 9, rating: 4.6 },
  { name: "Sunita Devi", phone: "9811000006", services: ["cook"], localities: ["indira nagar", "gomti nagar"], experienceYears: 6, rating: 4.9 },
  { name: "Geeta Sharma", phone: "9811000007", services: ["cook", "cleaner"], localities: ["aliganj", "jankipuram"], experienceYears: 4, rating: 4.8 },
  { name: "Kamla Bai", phone: "9811000008", services: ["cleaner"], localities: ["hazratganj", "lucknow"], experienceYears: 7, rating: 4.7 },
  { name: "Bablu Pal", phone: "9811000009", services: ["labour", "mason"], localities: ["chinhat", "lucknow"], experienceYears: 5, rating: 4.8 },
  { name: "Dinesh Prajapati", phone: "9811000010", services: ["mason", "labour"], localities: ["alambagh", "telibagh"], experienceYears: 18, rating: 4.9 },
];

async function seedDemoRequests() {
  // Demo requests carry idempotencyKey "demo-N"; remove them all with
  //   db.bookings.deleteMany({ idempotencyKey: /^demo-/ })
  if (await Booking.exists({ idempotencyKey: /^demo-/ })) {
    logger.info("Demo requests already present; skipping");
    return;
  }
  const svc = await Service.find({ isActive: true }).lean();
  const names = ["Priya Singh", "Amit Gupta", "Neha Mishra", "Rahul Tiwari", "Pooja Srivastava", "Vikas Pandey", "Anjali Shukla", "Rohit Awasthi", "Kavita Dubey", "Sanjay Maurya", "Ritu Saxena", "Manoj Rawat"];
  const areas = ["Gomti Nagar, Lucknow", "Aliganj", "Indira Nagar", "Hazratganj", "Alambagh", "Chinhat", "Jankipuram", "Aminabad"];
  const slots = ["morning", "afternoon", "evening"] as const;
  const today = Date.parse(todayInIndia());
  const docs = Array.from({ length: 28 }, (_, i) => {
    const s = svc[i % svc.length]!;
    const day = new Date(today + ((i % 6) + 1) * 86_400_000);
    return {
      reference: bookingReference(),
      service: { id: s._id, slug: s.slug, name: s.name, price: s.price },
      customer: { name: names[i % names.length]!, phone: `98${String(70000000 + i * 7919).padStart(8, "0")}`, locality: areas[i % areas.length]! },
      scheduledDate: day,
      timeSlot: slots[i % 3]!,
      language: i % 3 === 0 ? "en" : "hi",
      status: "pending" as const,
      history: [{ status: "pending" as const, at: new Date(), byName: "Customer" }],
      idempotencyKey: `demo-${i}`,
    };
  });
  await Booking.insertMany(docs);
  logger.info({ count: docs.length }, "Demo requests added");
}

async function main() {
  await connectMongo();
  await Promise.all([
    Service.syncIndexes(),
    Booking.syncIndexes(),
    Admin.syncIndexes(),
    Role.syncIndexes(),
    Provider.syncIndexes(),
    Customer.syncIndexes(),
    OtpChallenge.syncIndexes(),
    ProviderApplication.syncIndexes(),
  ]);
  logger.info("Indexes synced");

  const ops = services.map((s, i) => ({
    updateOne: { filter: { slug: s.slug }, update: { $set: { ...s, sortOrder: i, isActive: true } }, upsert: true },
  }));
  const result = await Service.bulkWrite(ops);
  logger.info({ upserted: result.upsertedCount, modified: result.modifiedCount }, "Services seeded");

  await ensureSuperAdminRole();
  for (const r of roles) {
    // $setOnInsert: never overwrite a default role an admin has since edited.
    await Role.updateOne(
      { nameKey: r.name.toLowerCase() },
      { $setOnInsert: { ...r, nameKey: r.name.toLowerCase() } },
      { upsert: true },
    );
  }
  logger.info("Roles seeded");

  for (const p of providers) {
    await Provider.updateOne({ phone: p.phone }, { $setOnInsert: { ...p, isActive: true } }, { upsert: true });
    // Demo work location = their first area. Only fills a missing one, never overwrites an admin's pin.
    const point = AREA_POINTS[p.localities[0]!];
    if (point) {
      await Provider.updateOne(
        { phone: p.phone, location: { $exists: false } },
        { $set: { location: { type: "Point", coordinates: point, label: `${p.localities[0]} (approx.)` } } },
      );
    }
  }
  logger.info({ count: providers.length }, "Providers seeded");

  if (process.argv.includes("--demo")) await seedDemoRequests();
}

main()
  .catch((err) => {
    logger.error({ err }, "Seed failed");
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
