#!/bin/bash
# ABIs for our networks from Sourcify's public download, into one local file. Nothing is asked per contract,
# so nobody learns which contracts you look at. Re-run to refresh (daily upstream).
#   abis/pull.sh            → ~/.iw-abis/abis.duckdb
#   CHAINS="1,8453" abis/pull.sh
set -euo pipefail
OUT="${IW_ABIS:-$HOME/.iw-abis}"
CHAINS="${CHAINS:-1,8453,42161,10,137,43114,56,100,42220,146,999,9745,4663,5042}"
S3="s3://sourcify-production-parquet-export/v2"
mkdir -p "$OUT"
DB="$OUT/abis.duckdb.new"
rm -f "$DB"
q() { echo "$(date +%H:%M:%S) $1"; duckdb "$DB" -c "LOAD httpfs; CREATE OR REPLACE SECRET s (TYPE s3, KEY_ID '', SECRET '', ENDPOINT 'storage.googleapis.com', URL_STYLE 'path'); SET preserve_insertion_order=false; $2"; }
duckdb "$DB" -c "INSTALL httpfs;"
q "1/3 addresses on our networks" "CREATE TABLE dep AS SELECT id, chain_id, address FROM read_parquet('$S3/contract_deployments/*.parquet') WHERE chain_id IN ($CHAINS);"
q "2/3 which code each one runs" "CREATE TABLE vc AS SELECT deployment_id, any_value(compilation_id) AS compilation_id FROM read_parquet('$S3/verified_contracts/*.parquet') WHERE deployment_id IN (SELECT id FROM dep) GROUP BY 1;"
q "3/3 the ABIs (the big one)" "CREATE TABLE cc AS SELECT id, name, json_extract(compilation_artifacts, '\$.abi')::VARCHAR AS abi FROM read_parquet('$S3/compiled_contracts/*.parquet') WHERE id IN (SELECT compilation_id FROM vc);"
# one row per different ABI: thousands of tokens share one
q "pack" "CREATE TABLE abi AS SELECT md5(abi) AS hash, any_value(abi) AS abi FROM cc WHERE abi IS NOT NULL GROUP BY 1;
CREATE TABLE contract AS SELECT d.chain_id, d.address, c.name, md5(c.abi) AS hash FROM dep d JOIN vc v ON v.deployment_id = d.id JOIN cc c ON c.id = v.compilation_id WHERE c.abi IS NOT NULL ORDER BY d.chain_id, d.address;
DROP TABLE dep; DROP TABLE vc; DROP TABLE cc; CHECKPOINT;
SELECT chain_id, count(*) contracts FROM contract GROUP BY 1 ORDER BY 2 DESC; SELECT count(*) different_abis FROM abi;"
duckdb "$DB" -c "VACUUM;" || true
# DROP leaves the space in the file: copy to a fresh one
rm -f "$OUT/abis.duckdb.tmp"
duckdb "$OUT/abis.duckdb.tmp" -c "ATTACH '$DB' AS old (READ_ONLY); CREATE TABLE abi AS SELECT * FROM old.abi; CREATE TABLE contract AS SELECT * FROM old.contract;"
mv "$OUT/abis.duckdb.tmp" "$OUT/abis.duckdb"; rm -f "$DB"
echo "$(date +%H:%M:%S) done"; ls -lh "$OUT/abis.duckdb"

# names for custom errors, from the same copy
node "$(dirname "$0")/errors.mjs"
