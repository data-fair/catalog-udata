import { strict as assert } from 'node:assert'
import { it, describe, before, after } from 'node:test'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'fs-extra'
import { getResource } from '../lib/imports.ts'

const log: any = { step: async () => {}, info: async () => {}, warning: async () => {} }
const tmpDir = './data/test/imports'

let remoteDataset: Record<string, any>
const server = http.createServer((req, res) => {
  if (req.url!.startsWith('/api/1/datasets/licenses')) {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify([
      { id: 'fr-lo', title: 'Licence Ouverte', url: 'https://www.etalab.gouv.fr/licence-ouverte' },
      { id: 'other-open', title: 'Autre (Ouverte)', url: null }
    ]))
  } else if (req.url!.startsWith('/api/1/datasets/ds1')) {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(remoteDataset))
  } else if (req.url === '/file.csv') {
    res.writeHead(200, { 'content-type': 'text/csv' })
    res.end('a,b\n1,2\n')
  } else if (req.url === '/truncated.csv') {
    res.writeHead(200, { 'content-type': 'text/csv', 'content-length': '100000' })
    res.write('a,b\n1,2\n')
    setTimeout(() => res.socket!.destroy(), 50)
  }
})

const importResource = (fileName = 'file.csv') => {
  const baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/`
  remoteDataset.resources = [{ id: 'r1', title: 'Resource', url: baseUrl + fileName, format: 'csv' }]
  return getResource({ catalogConfig: { url: baseUrl }, secrets: {}, importConfig: {}, resourceId: 'ds1:r1', tmpDir, log } as any)
}

describe('getResource', () => {
  before(async () => {
    await fs.emptyDir(tmpDir)
    await new Promise<void>(resolve => server.listen(0, resolve))
  })
  after(() => server.close())

  it('reads license, frequency and keywords from the remote dataset', async () => {
    remoteDataset = { id: 'ds1', title: 'Dataset', license: 'fr-lo', frequency: 'annual', tags: ['geo', 'insee'] }
    const resource = await importResource()
    assert.deepEqual(resource.license, { title: 'Licence Ouverte', href: 'https://www.etalab.gouv.fr/licence-ouverte' })
    assert.equal(resource.frequency, 'annual')
    assert.deepEqual(resource.keywords, ['geo', 'insee'])
  })

  it('drops a license without url and a frequency data-fair does not accept', async () => {
    remoteDataset = { id: 'ds1', title: 'Dataset', license: 'other-open', frequency: 'unknown' }
    const resource = await importResource()
    assert.equal(resource.license, undefined)
    assert.equal(resource.frequency, undefined)
  })

  it('fails when the download is interrupted', { timeout: 5000 }, async () => {
    remoteDataset = { id: 'ds1', title: 'Dataset' }
    await assert.rejects(importResource('truncated.csv'))
  })
})
