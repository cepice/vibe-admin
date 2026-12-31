// Shodné okraje vypíšeme jen jednou. Pro velký prostředek ukážeme oba bloky
// celé, aby paměť telefonu nerostla kvadraticky s počtem řádků.
export function diffLines(before, after) {
  const split = text => text === null ? [] : text.split("\n");
  const a = split(before), b = split(after), lines = [];
  let i = 0, endA = a.length, endB = b.length;
  while (i < endA && i < endB && a[i] === b[i]) lines.push("  " + a[i++]);
  while (endA > i && endB > i && a[endA-1] === b[endB-1]) { endA--; endB--; }
  const start = i, width = endB-start+1;
  let j = start;
  if ((endA-start+1)*width <= 1000000) {
    const lcs = new Uint32Array((endA-start+1)*width);
    const pos = (x,y) => (x-start)*width + y-start;
    for (let x=endA-1; x>=start; x--) {
      for (let y=endB-1; y>=start; y--) {
        const k = pos(x,y);
        lcs[k] = a[x] === b[y] ? 1 + lcs[k+width+1] : Math.max(lcs[k+width],lcs[k+1]);
      }
    }
    while (i < endA && j < endB) {
      const k = pos(i,j);
      if (a[i] === b[j]) { lines.push("  " + a[i++]); j++; }
      else if (lcs[k+width] >= lcs[k+1]) lines.push("- " + a[i++]);
      else lines.push("+ " + b[j++]);
    }
  }
  while (i < endA) lines.push("- " + a[i++]);
  while (j < endB) lines.push("+ " + b[j++]);
  while (i < a.length) lines.push("  " + a[i++]);
  return lines;
}
