import { photoApi, usePhotos } from '../photo/store'
import { useStore } from './store'

/** Adds whatever was dropped or picked, and shows the mode it belongs to. */
export async function addAny(paths: string[]) {
  const main = useStore.getState()
  try {
    const { videos, photos } = await photoApi.sortPaths(paths)
    const mode = main.settings.mode
    if (photos.length && !videos.length && mode !== 'photo') main.saveSettings({ mode: 'photo' })
    if (videos.length && !photos.length && mode !== 'video') main.saveSettings({ mode: 'video' })
    if (!videos.length && !photos.length) {
      const nothing = 'No videos or photos were found there.'
      if (mode === 'photo') usePhotos.getState().set({ error: nothing })
      else main.set({ error: nothing })
    }
    await Promise.all([photos.length ? usePhotos.getState().add(photos) : null, videos.length ? main.addPaths(videos) : null])
  } catch (e) {
    main.set({ error: String(e) })
  }
}
