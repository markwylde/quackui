/** Report edits live in @quackui/report; this adds the drag payload type for the web app. */

export {
  type Action,
  addToZone,
  BLOCK_ZONES,
  type FieldRef,
  moveInZone,
  newBlock,
  nextId,
  reduce,
  refuseDrop,
  removeField,
  removeFromZone,
  resolveField,
  setChartType,
  ZONE_CAP,
  zoneIds,
} from "@quackui/report";
export { FIELD_DRAG_MIME as FIELD_MIME } from "@/components/model/FieldTree";
