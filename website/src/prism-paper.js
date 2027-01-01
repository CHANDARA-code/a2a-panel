export default {
  plain: { color: '#2b2636', backgroundColor: '#f2f0e8' },
  styles: [
    { types: ['comment', 'prolog', 'doctype', 'cdata'], style: { color: '#635d52' } },
    { types: ['string', 'attr-value', 'char', 'inserted'], style: { color: '#33632d' } },
    { types: ['keyword', 'tag', 'selector', 'operator', 'deleted'], style: { color: '#95381a' } },
    { types: ['function', 'class-name', 'builtin'], style: { color: '#28548a' } },
    { types: ['property', 'attr-name', 'variable', 'literal-property'], style: { color: '#74397f' } },
    { types: ['number', 'boolean', 'constant', 'symbol'], style: { color: '#7d4500' } },
    { types: ['punctuation'], style: { color: '#55505f' } }
  ]
};
