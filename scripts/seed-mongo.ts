import "dotenv/config";
import { closeMongo, getMongoDbName, isMongoConfigured } from "../server/mongo";
import { seedCatalogIntoMongo } from "../server/twiggy";

if (!isMongoConfigured()) {
  console.error(
    "MONGODB_URI is not set. Copy .env.example to .env and paste your MongoDB Atlas connection string."
  );
  process.exit(1);
}

seedCatalogIntoMongo()
  .then((counts) => {
    console.log(
      `Seeded MongoDB database "${getMongoDbName()}": ${counts.restaurants} restaurants, ${counts.dishes} dishes, indexes ensured.`
    );
  })
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeMongo();
  });
