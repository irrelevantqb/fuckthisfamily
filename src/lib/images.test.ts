import { describe, expect, it } from 'vitest'
import { fitSize, squareCrop } from './images'

describe('fitSize', () => {
  it('shrinks a tall phone photo to fit', () => {
    expect(fitSize(3024, 4032, 1600)).toEqual({ width: 1200, height: 1600 })
  })
  it('never enlarges', () => {
    expect(fitSize(300, 200, 512)).toEqual({ width: 300, height: 200 })
  })
})

describe('squareCrop', () => {
  it('takes the middle square', () => {
    expect(squareCrop(4000, 3000)).toEqual({ sx: 500, sy: 0, side: 3000 })
  })
})
