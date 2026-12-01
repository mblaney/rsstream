import fs from "fs/promises"

// Returns the data saved in file, or null when there isn't any.
export async function readJsonFile(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"))
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.log(`Error loading ${file}:`, err.message)
    }
    return null
  }
}

// Returns a function that saves what data returns to file. Each save writes
// to a temporary file first, so that a crash can't leave a partly written
// file, and saves made while one is in progress are written together once it's
// done.
export function jsonFile(file, data) {
  let writing = null
  let next = null

  const write = async () => {
    const tmp = `${file}.tmp`
    await fs.writeFile(tmp, JSON.stringify(data()))
    await fs.rename(tmp, file)
  }
  const save = () => {
    if (next) return next
    if (!writing) {
      writing = write().finally(() => (writing = null))
      return writing
    }

    next = writing
      .catch(() => {})
      .then(() => {
        next = null
        return save()
      })
    return next
  }
  return save
}
