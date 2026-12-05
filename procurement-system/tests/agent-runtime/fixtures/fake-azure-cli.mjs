const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args[0] !== "account" || args[1] !== "get-access-token" ||
    args.includes("--tenant") ||
    !args.includes("--subscription") || value("--subscription") !== process.env.FOUNDRY_TEST_SUBSCRIPTION ||
    value("--resource") !== "https://cognitiveservices.azure.com") {
  console.error("The synthetic CLI requires the configured subscription and inference audience and rejects combining subscription with tenant.");
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  accessToken: process.env.FOUNDRY_TEST_TOKEN ?? `e30.${Buffer.from(JSON.stringify({ tid: process.env.FOUNDRY_TEST_TENANT })).toString("base64url")}.synthetic`,
  expires_on: Math.floor(Date.now() / 1000) + 3600,
  expiresOn: "2099-01-01 00:00:00.000000",
}));
