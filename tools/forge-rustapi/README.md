# Plugin Forge — automatic Rust API

Keeps the "current Rust API" that Plugin Forge's Check & Fix and prompts use up to date, with nothing
installed on any Rust server:

- every hour it asks Steam (anonymous, like SteamCMD) for the current Rust Dedicated Server build and
  GitHub for the latest Oxide.Rust release;
- when one changed, it downloads only `RustDedicated_Data/Managed/*.dll` (not the whole server), puts
  the Oxide files over them and reads all types and members straight from the DLLs (`dotnetmeta.js`;
  nothing is executed, works on x64 and ARM);
- prefab paths come from the game code and corrosionhour.com, item shortnames from corrosionhour.com;
- the result goes to `FORGE_DATA_DIR/rust-api.json.gz`, served by `/api/rustapi`.

Install once on the website server: `sudo bash /var/www/rustwire/tools/forge-rustapi/install.sh`

- Check now: `sudo systemctl start forge-rustapi`
- Log: `journalctl -u forge-rustapi -n 50 --no-pager`
- Rebuild even without an update: `sudo -u ubuntu FORGE_DATA_DIR=~ubuntu/forge-data NODE_PATH=/opt/forge-rustapi/node_modules node /var/www/rustwire/tools/forge-rustapi/update.js --force`
