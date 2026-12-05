import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Story } from 'effect/ui/testing'

import { SEED_MEMBERS, seed } from '#app/seed'

import { Message, Move, TeamMapPage } from './page.ts'
import { citiesOf, openIn } from './places.ts'

/* The cities from the places table, and what a browser may post. */

const { issues } = seed(Date.UTC(2026, 10, 25, 12))
const rows = [
  { member_id: 'ada', city: 'London', longitude: -0.1, latitude: 51.5 },
  { member_id: 'alan', city: 'London', longitude: -0.2, latitude: 51.6 },
  { member_id: 'grace', city: 'New York', longitude: -74, latitude: 40.7 },
  { member_id: 'nobody', city: 'Paris', longitude: 2.3, latitude: 48.9 },
]

describe('team map', () => {
  it('groups members by city, with their open issues', () => {
    const cities = citiesOf(rows, SEED_MEMBERS, issues)
    assert.deepStrictEqual(cities.map(city => [city.name, city.people.map(person => person.id)]), [
      ['London', ['ada', 'alan']],
      ['New York', ['grace']],
    ])
    const london = cities[0]!
    assert.closeTo(london.longitude, -0.15, 1e-9)
    const adaOpen = issues.filter(issue => issue.assigneeId === 'ada' && issue.status !== 'done' && issue.status !== 'canceled').length
    assert.strictEqual(london.people[0]!.open.length, adaOpen)
    assert.strictEqual(openIn(london), london.people.reduce((sum, person) => sum + person.open.length, 0))
  })

  it.effect('selects only cities it shows, and moves the marker only after asking', () =>
    Effect.gen(function* () {
      const shell = { me: SEED_MEMBERS[0]!, counts: { my: 0, ENG: 0, DES: 0 }, nav: [] }
      const s = yield* Story.make(TeamMapPage, { shell, cities: citiesOf(rows, SEED_MEMBERS, issues) })
      s.send(Message.ClickedCity({ name: 'Atlantis' }))
      assert.isNull(s.model.selected)
      s.send(Message.ClickedCity({ name: 'London' }))
      assert.strictEqual(s.model.selected, 'London')
      // A picked location before "Move my marker" is ignored.
      s.send(Message.PickedLocation({ longitude: 13.4, latitude: 52.5 })).expectNone()
      s.send(Message.ClickedMove())
        .send(Message.PickedLocation({ longitude: 999, latitude: 52.5 }))
        .expectNone()
        .send(Message.PickedLocation({ longitude: 13.4, latitude: 52.5 }))
        .expectExact(Move.make({ memberId: 'ada', longitude: 13.4, latitude: 52.5 }))
      assert.isFalse(s.model.moving)
      s.resolve(Move, 'Moved your marker.')
      assert.strictEqual(s.model.notice, 'Moved your marker.')
    }).pipe(Effect.scoped),
  )
})
