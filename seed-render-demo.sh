#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_ROOT"

if [[ ! -f "server/package.json" ]]; then
  echo "Run this script from the IntelliStock repository; server/package.json was not found." >&2
  exit 1
fi

for command_name in node npm; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Required command not found: $command_name" >&2
    exit 1
  fi
done

read -r -p "Render PostgreSQL external hostname: " DB_HOST
read -r -p "Database name: " DB_NAME
read -r -p "Database user: " DB_USER
read -r -p "Database port [5432]: " DB_PORT
DB_PORT="${DB_PORT:-5432}"
read -r -s -p "Database password: " DB_PASSWORD
printf '\n'

if [[ -z "$DB_HOST" || -z "$DB_NAME" || -z "$DB_USER" || -z "$DB_PASSWORD" ]]; then
  echo "Database hostname, name, user, and password are required." >&2
  exit 1
fi

if [[ ! "$DB_PORT" =~ ^[0-9]+$ ]]; then
  echo "Database port must be a number." >&2
  exit 1
fi

export DB_HOST DB_NAME DB_USER DB_PORT DB_PASSWORD
trap 'unset DB_PASSWORD' EXIT

echo "Checking that the database hostname resolves..."
node -e 'require("node:dns").lookup(process.env.DB_HOST, (error, address) => {
  if (error) {
    console.error(`DNS lookup failed for the supplied hostname: ${error.message}`);
    process.exitCode = 1;
  } else {
    console.log(`Hostname resolves to ${address}.`);
  }
});'

echo "Appending demo data. Existing demo seed rows will not be deleted."
PGSSLMODE=require \
SEED_APPEND=true \
SEED_PRODUCTS=150 \
SEED_CUSTOMERS=150 \
SEED_SALES=2000 \
SEED_INVOICES=125 \
SEED_DAYS=90 \
npm run seed:demo --prefix server
