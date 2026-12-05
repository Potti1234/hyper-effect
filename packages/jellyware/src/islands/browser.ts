/* What an extension's island imports in the browser (inside its frame):
   the contract and `runIsland`. */

export { type IslandSpec, defineIsland } from './contract.ts'
export { type IslandComponent, runIsland } from './frame.ts'
