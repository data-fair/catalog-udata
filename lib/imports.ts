import type { CatalogPlugin, Resource, GetResourceContext } from '@data-fair/types-catalogs'
import type { UDataConfig } from '#types'

import axios from '@data-fair/lib-node/axios.js'
import { dropApiKeyOnRedirect } from './api-key.ts'
import { getFileExtension } from './file-extension.ts'

// Frequencies accepted by catalogs and data-fair: udata also has unknown, punctual, hourly, etc.
// https://github.com/data-fair/catalogs/blob/master/types-catalogs/resource/schema.ts
const FREQUENCIES = new Set(['triennial', 'biennial', 'annual', 'semiannual', 'threeTimesAYear', 'quarterly', 'bimonthly', 'monthly', 'semimonthly', 'biweekly', 'threeTimesAMonth', 'weekly', 'semiweekly', 'threeTimesAWeek', 'daily', 'continuous', 'irregular'])

export const getResource = async ({ catalogConfig, secrets, importConfig, resourceId, tmpDir, log }: GetResourceContext<UDataConfig>): ReturnType<CatalogPlugin['getResource']> => {
  // Decode the composite ID (format: "datasetId:resourceId")
  const parts = resourceId.split(':')
  if (parts.length !== 2) {
    throw new Error(`Invalid resource ID format: ${resourceId}. Expected: "datasetId:resourceId"`)
  }
  const [datasetId, udataResourceId] = parts
  await log.step('Retrieving resource information')
  await log.info(`datasetId=${datasetId}, resourceId=${udataResourceId}`)

  // Axios configuration with API key if available
  const axiosOptions: Record<string, any> = { headers: {}, beforeRedirect: dropApiKeyOnRedirect(catalogConfig.url) }
  if (secrets.apiKey) axiosOptions.headers['X-API-KEY'] = secrets.apiKey

  // Get the dataset containing the resource
  const dataset = (await axios.get(
    new URL(`api/1/datasets/${datasetId}`, catalogConfig.url).href,
    axiosOptions
  )).data
  await log.info(`Dataset title: ${dataset.title}`)

  // Find the specific resource in the dataset
  const udataResource = dataset.resources?.find((r: any) => r.id === udataResourceId)
  if (!udataResource) {
    throw new Error(`Resource ${udataResourceId} not found in dataset ${datasetId}`)
  }
  await log.info(`Resource title: ${udataResource.title}`)

  if (!udataResource.url) { throw new Error(`Resource ${udataResourceId} has no download link`) }
  await log.info(`Download URL: ${udataResource.url}`)

  await log.step('Downloading the file')
  // Download the resource
  const fs = await import('node:fs')
  const path = await import('path')

  const response = await axios.get(udataResource.url, {
    responseType: 'stream'
  })

  // Determine the file extension from the URL, the udata format or the Content-Type
  const extension = getFileExtension(
    new URL(udataResource.url).pathname,
    udataResource.format,
    response.headers['content-type'] as string | undefined
  )
  await log.info(`File extension determined: ${extension}`)

  // Create a filename
  // Strip the extension from the title when it already ends with it (e.g. "decp.csv.gz")
  let rawTitle: string = udataResource.title ?? ''
  if (rawTitle.toLowerCase().endsWith(extension)) rawTitle = rawTitle.slice(0, -extension.length)
  const resourceTitle = rawTitle.replace(/[^a-zA-Z0-9]/g, '_') || 'resource'
  const fileName = `${resourceTitle}${extension}`
  const filePath = path.join(tmpDir, fileName)
  await log.info(`Downloading resource to ${fileName}`)

  // Create write stream
  const writeStream = fs.createWriteStream(filePath)
  response.data.pipe(writeStream)

  // Return a promise that resolves with the file path
  await new Promise((resolve, reject) => {
    writeStream.on('finish', () => resolve(filePath))
    writeStream.on('error', (error) => reject(error))
  })
  await log.info(`Resource ${udataResource.title} downloaded successfully!`)

  await log.step('Preparing the dataset')

  const title = importConfig.useDatasetTitle ? dataset.title : udataResource.title
  const description = importConfig.useDatasetDescription ? dataset.description : udataResource.description
  await log.info(`Dataset title from ${importConfig.useDatasetTitle ? 'remote dataset' : 'remote resource'}: ${title}`)
  await log.info(`Dataset description from ${importConfig.useDatasetDescription ? 'remote dataset' : 'remote resource'}: ${description?.substring(0, 100)}${description?.length > 100 ? '...' : ''}`)

  const udataLicenses: { id: string, title: string, url: string }[] = (await axios.get(new URL('api/1/datasets/licenses', catalogConfig.url).href, axiosOptions)).data
  const udataLicense = udataLicenses.find((l: any) => l.id === dataset.license)
  // data-fair requires a license href, udata has none for notspecified and the other-* licenses
  const license = udataLicense?.url ? { title: udataLicense.title, href: udataLicense.url } : undefined
  if (license) await log.info(`License found: ${license.title}`)
  else await log.warning(`No usable license on the remote dataset (${dataset.license ?? 'none'})`)
  const frequency = FREQUENCIES.has(dataset.frequency) ? dataset.frequency : undefined

  const resource: Resource = {
    id: resourceId,
    title: importConfig.useDatasetTitle ? dataset.title : udataResource.title,
    description: importConfig.useDatasetDescription ? dataset.description : udataResource.description,
    filePath,
    format: udataResource.format,
    frequency,
    license,
    keywords: dataset.tags,
    mimeType: udataResource.mime,
    origin: dataset.page,
    size: udataResource.filesize
  }
  return resource
}
