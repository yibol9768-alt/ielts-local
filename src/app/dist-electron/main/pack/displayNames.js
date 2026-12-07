// 旧包在读取时使用同一套显示规则，新包在写入清单和计算哈希前使用这些规则。
const legacyAlbumNames = new Map([
  ["2056561736288907265", "听力 · 全年高频"],
  ["2065405851121795074", "听力 · 机经资料"],
  ["2061451478900510721", "阅读 · 12 月高频"],
  ["2061451682714324993", "阅读 · 12 月中频"],
  ["2056561475252203522", "阅读 · 11 月高频"],
  ["2056561323720388610", "阅读 · 11 月中频"],
  ["2058062087176896514", "阅读 · 增补"],
  ["2065296563455967233", "阅读 · 背景资料"],
  ["2073433017335480321", "写作 · 小作文高频"],
  ["2072937087343591426", "写作 · 大作文高频"],
]);

const sourceLabel = /(?<![a-zａ-ｚ])[a-zａ-ｚ]\s*家(?!庭|人|长|园|乡|具|用|族|居|国)/giu;
const brand = /\u4e5d分\s*学长(?:考雅)?|(?:www\.)?9\x66nnn(?:\.com)?/gi;

export function cleanDisplayText(text) {
  if (typeof text !== "string") return text;
  if (/^[a-zａ-ｚ]\s*家\s*未收录$/iu.test(text.trim())) return "增补";
  const clean = text.replace(/[（(][a-zａ-ｚ]\s*家\s*未收录[）)]/giu, "")
    .replace(sourceLabel, "").replace(brand, "").replace(/\u5404家题库(?:集合)?/g, "题库");
  return clean === text ? text : clean.trim();
}

export function packDisplayFields(pack) {
  return {
    ...pack,
    name: (typeof pack.name === "string" && cleanDisplayText(pack.name)) || "题包",
    ...cleanFields(pack, ["author", "description", "importedFrom"]),
  };
}

export function albumDisplayNames(packageName, albums) {
  const base = typeof packageName === "string" ? cleanDisplayText(packageName).trim().replace(/\s*[0-9]+\s*[／/]\s*[0-9]+\s*$/, "") : "";
  const single = albums.length === 1 && base && base !== "题包" && !/^题包（专辑 [\d,]+）$/.test(base);
  return new Map(albums.map((album) => {
    const id = String(album.id);
    return [id, (single ? base : legacyAlbumNames.get(id)) || cleanDisplayText(album.title) || cleanDisplayText(album.titleZh) || "题库"];
  }));
}

function cleanFields(item, fields) {
  const cleaned = {};
  for (const key of fields) {
    if (typeof item[key] === "string") cleaned[key] = cleanDisplayText(item[key]);
  }
  return cleaned;
}

const displayFields = ["title", "titleZh", "subtitle", "tagText", "description"];

function namedItem(item, name) {
  return {
    ...item, ...cleanFields(item, displayFields),
    ...(name && { title: name, ...(typeof item.titleZh === "string" && { titleZh: name }) }),
  };
}

function unitRow(row) {
  const item = namedItem(row);
  if (typeof row.unitLabel?.text === "string") item.unitLabel = { ...row.unitLabel, text: cleanDisplayText(row.unitLabel.text) };
  return item;
}

export const albumContentFiles = ["content/catalog/albums.json", "content/writing/albums.json"];
const unitRows = /^content\/(?:catalog|writing)\/album-units\/[^/]+\.json$/;
const unitFile = /^content\/units\/[^/]+\.json$/;
const writingUnitFile = /^content\/writing\/units\/[^/]+\.json$/;
const titlesFile = "content/catalog/title-directory.json";
const frequencyFile = "content/catalog/high-frequency.json";

export function hasDisplayMetadata(file) {
  return albumContentFiles.includes(file) || unitRows.test(file) || unitFile.test(file) ||
    writingUnitFile.test(file) || file === titlesFile || file === frequencyFile;
}

export function cleanPackContent(file, value, names) {
  if (value == null) return value;
  if (albumContentFiles.includes(file) && Array.isArray(value.albums)) {
    return { ...value, albums: value.albums.map((album) => ({
      ...namedItem(album, names?.get(String(album.id))),
      ...(typeof album.groupTitle === "string" && { groupTitle: "题库" }),
      ...(typeof album.groupName === "string" && { groupName: "题库" }),
    })) };
  }
  if (unitRows.test(file) && Array.isArray(value.units)) {
    return { ...value, units: value.units.map(unitRow) };
  }
  if (file === frequencyFile && Array.isArray(value.boards)) {
    return { ...value, boards: value.boards.map((board) => ({
      ...namedItem(board, names?.get(String(board.albumId))),
      slots: (board.slots || []).map((slot) => ({ ...slot, ...cleanFields(slot, ["label"]), list: (slot.list || []).map(unitRow) })),
    })) };
  }
  if (file === titlesFile && Array.isArray(value.items)) return { ...value, items: value.items.map(unitRow) };
  if (unitFile.test(file)) return namedItem(value);
  if (writingUnitFile.test(file) && value.unit) return { ...value, unit: namedItem(value.unit) };
  return value;
}
