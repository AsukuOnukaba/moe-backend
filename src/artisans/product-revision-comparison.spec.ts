import { productValuesEqual } from './artisans.service';

describe('product revision comparison', () => {
  it('treats transformed or signed image URLs as the same asset', () => {
    expect(productValuesEqual(
      ['https://res.cloudinary.com/demo/image/upload/v12/c_fill,w_300/products/card.jpg?sig=one'],
      ['https://res.cloudinary.com/demo/image/upload/products/card.jpg?sig=two'],
      true,
    )).toBe(true);
  });

  it('ignores persisted relation metadata while detecting real changes', () => {
    expect(productValuesEqual(
      [{ typeName: 'color', options: [{ id: 1, productId: 7, label: 'Black', value: 'black', position: 0 }] }],
      [{ typeName: 'color', options: [{ label: 'Black', value: 'black', position: 0 }] }],
    )).toBe(true);
    expect(productValuesEqual('Old description', 'New description')).toBe(false);
  });
});
