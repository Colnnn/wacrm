import { describe, expect, it } from 'vitest'
import { needsPriceReview } from './intake-policy'

describe('enquiry-only replies', () => {
  const history = [{ role: 'user' as const, content: 'Can quote? Budget below 1k.' }]
  it.each([
    'We can do it for $1,000.',
    'Our price is 420 per panel.',
    'The price is $400.',
    'Your budget is S$850.',
    'Quote is SGD 800, plus 5% discount.',
    'The rate is 50 psf.',
    'We will guarantee delivery tomorrow.',
    '价格是500元。',
    'Our team will prepare a quote today.',
    'Our team will review the timing and prepare the quote personally.',
    'We can work within your budget.',
    'Your budget is 600.',
    'Estimated price: 600.',
    'The ballpark is 500.',
    'Our discount of 12% applies today.',
    'I can offer you 5 % off.',
    'It costs about 500 to make.',
    'Your budget is USD 1000.',
  ])('withholds %s', (text) => expect(needsPriceReview(text, history)).toBe(true))

  it.each([
    'Our team will review your request for a quote today.',
    'I’ve noted your budget of under S$1,000.',
    'What size is the sign?',
    'You need 2 signs, 3 ft × 2 ft, next month.',
    'Pricing depends on dimensions, artwork and installation.',
    'I can’t issue a quote directly, but our team will review your signage request.',
    'We close at 6 pm.',
  ])('permits %s', (text) => expect(needsPriceReview(text, history)).toBe(false))

  it('does not authorise a dimension or quantity as the budget', () => {
    const source = [{ role: 'user' as const, content: '2 pcs 1200 x 450mm budget 800 total' }]
    for (const price of ['2', '450', '1200', '500']) {
      expect(needsPriceReview('Your budget is S$' + price, source)).toBe(true)
    }
    expect(needsPriceReview('Your preferred budget is SGD 800 total.', source)).toBe(false)
  })

  it('accepts numeric replies to a budget question and a labelled amount', () => {
    expect(needsPriceReview('Your budget is SGD 800.', [
      { role: 'assistant', content: 'Do you have a budget in mind?' },
      { role: 'user', content: '800 total' },
    ])).toBe(false)
    expect(needsPriceReview('A total budget of S$500.', [
      { role: 'user', content: '60 x 20cm. $500 total budget.' },
    ])).toBe(false)
  })
})
