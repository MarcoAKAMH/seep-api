// Keep a mixed measurement together: the "3" in "3 1/2" must not match "13 1/2".
const fractions = { '1/2': '½', '1/4': '¼', '3/4': '¾', '1/8': '⅛', '3/8': '⅜', '5/8': '⅝', '7/8': '⅞' };
const fields = ['i.sku', 'i.nombre_comercial', 'i.nombre_tecnico'];

function productSearch(query) {
  const normalized = query.replace(/[½¼¾⅛⅜⅝⅞]/g, glyph =>
    ' ' + Object.keys(fractions).find(key => fractions[key] === glyph))
    .normalize('NFKC').replace(/[⁄∕]/g, '/').replace(/\s*\/\s*/g, '/').trim();
  const tokens = normalized.match(/\d+[\s-]+\d+\/\d+|[^\s]+/gu) || [];
  const params = {};
  const terms = Array.from(new Set(tokens)).map((token, index) => {
    const key = 'term' + index;
    const measurement = token.match(/^(?:(\d+)[\s-]+)?(\d+)\/(\d+)$/);
    let predicate;
    if (measurement) {
      const [, whole, numerator, denominator] = measurement;
      const glyph = fractions[numerator + '/' + denominator];
      const fraction = numerator + '[[:space:]]*[/⁄∕][[:space:]]*' + denominator;
      const prefix = whole ? whole + '[[:space:]-]+' : '';
      const alternative = glyph ? '|' + (whole ? whole + '[[:space:]-]*' : '') + glyph : '';
      params[key] = '(^|[^0-9])(' + prefix + fraction + alternative + ')([^0-9]|$)';
      predicate = 'REGEXP :' + key;
    } else {
      params[key] = '%' + token.replace(/[!%_]/g, c => '!' + c) + '%';
      predicate = 'LIKE :' + key + " ESCAPE '!'";
    }
    return '(' + fields.map(field => 'CONVERT(' + field + ' USING utf8mb4) COLLATE utf8mb4_unicode_ci ' + predicate).join(' OR ') + ')';
  });
  return { sql: terms.join(' AND ') || '1=1', params };
}

module.exports = { productSearch };
