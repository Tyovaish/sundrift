# SUNDRIFT — Lo-Fi Space Frontier

A mobile-friendly, portrait-mode **Three.js** 2D top-down space shooter, frontier trading, colonization, and galactic conquest **Progressive Web App (PWA)** with a warm sunset lo-fi aesthetic and procedural Web Audio synth soundscape.

**Play Live:** https://tyovaish.github.io/sundrift/

## Features
- **Warm Sunset Lo-Fi Three.js Renderer**: Top-down orthographic camera, stepped terminator planet shaders, dusk parallax starfields, dynamic Fog of War, extraction beams, sonar probe rings, dashed trade/relay routes, and modular player ships that visibly mount equipped parts.
- **Three Playable Factions**:
  - **Solstice Accord** — Peaceful progress, `-35%` colonization cost, free probes, `+30%` Science & Culture, boosted Diplomatic Assimilation.
  - **Iron Meridian** — Total extraction, `+45%` mining speed, `+25%` ore yield, Strip-Mine bursts, `+20%` weapon & siege damage.
  - **Vesper Freebooters** — Mercenary smugglers, `+35%` black-market contraband profit, `+40%` bounty payouts, `+15%` Rare/Relic loot odds, faster Hyper-Fuel.
- **Risk & Reward Extraction Loop**: Probe uncharted worlds across 4 expanding Fog-of-War rings, orbit to extract resources, trade legal & black-market goods dynamically—and survive enemy patrols and raiders (ship destruction wipes all carried cargo!).
- **Loot-Style Modular Ship Parts**: Equip procedural Weapons, Storage pods, Hyper-Fuel thrusters, Hull/Shields, and Utility modules across 4 rarity tiers (`Dust`, `Sage`, `Amber`, `Relic`).
- **Colonies, Routes & Raids**: Colonize worlds with 4 focuses (**Extraction**, **Industrialization**, **Science**, **Culture**), build automated Trade & Manufacturing routes with visible couriers, and defend against Bandit/Smuggler ambushes.
- **Quests, Bounties & Tech Trees**: Complete delivery, smuggling, colony strike, and named Bounty hunts (tracked by last-known planet), unlock Colony / Ship / Relay Tech Trees, and build Subspace Relays to fast-travel across space.
- **Installable Offline PWA**: Add to Home Screen on iOS/Android for standalone portrait play with offline Service Worker caching and `localStorage` auto-save.
- **Multiplayer-Ready Architecture**: Headless simulation in `src/sim/` has zero DOM/Three.js dependencies, stores players by `PlayerId` (`state.players`), and routes all actions through serializable `GameCommand`s via `IGameTransport` (`src/net/transport.ts`).

## Controls
- **Mobile Portrait**: Drag anywhere on the playfield for one-thumb steering (smart auto-fire), tap enemies to focus target, use right-thumb buttons for `BOOST`, `PROBE`, and `DOCK`.
- **Desktop**: `WASD` / Arrow keys to steer, `Shift` / `Space` to boost, `P` Probe, `E` Dock, `M` Map, `I` Ship, `R` Routes, `T` Tech, `Q` Quests.

## Local Development
```bash
npm install
npm run dev
npm test
npm run build
```
