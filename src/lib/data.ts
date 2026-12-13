export type Track = { id: string; title: string; artist: string; genre: string; sub: string; moods: Mood[]; energy: number; ytId: string; dur: number }
export type Mood = 'energia' | 'foco' | 'treino' | 'relaxar' | 'festa' | 'triste'

export type GenreDef = {
  id: string
  label: string
  subs: string[]
  color: string
  queries: string[]
  instrumentalOk?: boolean
}

export const MOODS: { id: Mood | 'all'; label: string }[] = [
  { id: 'all', label: 'Tudo' }, { id: 'energia', label: 'Energia' }, { id: 'foco', label: 'Foco' },
  { id: 'treino', label: 'Treino' }, { id: 'relaxar', label: 'Relaxar' }, { id: 'festa', label: 'Festa' }, { id: 'triste', label: 'Melancolia' },
]

export const GENRES: GenreDef[] = [
  { id: 'rock', label: 'Rock', subs: ['Alternativo', 'Indie', 'Clássico', 'Grunge', 'Rock Nacional'], color: '#b91c1c', queries: ['indie rock essentials', 'classic rock hits', 'alternative rock top songs', 'rock nacional classicos'] },
  { id: 'pop', label: 'Pop', subs: ['Dance Pop', 'Synthpop', 'Pop Atual', 'Pop Nacional'], color: '#be185d', queries: ['pop hits 2025', 'synthpop dance pop essentials', 'pop internacional sucessos', 'pop brasil hits'] },
  { id: 'hiphop', label: 'Hip-Hop / Rap', subs: ['Trap', 'Boom Bap', 'Conscious', 'Rap Nacional'], color: '#a16207', queries: ['hip hop essentials', 'trap rap hits', 'boom bap classic rap', 'rap nacional classicos'] },
  { id: 'eletronica', label: 'Eletrônica', subs: ['House', 'Synthwave', 'Techno', 'Drum & Bass'], color: '#1d4ed8', queries: ['electronic house hits', 'synthwave retrowave essentials', 'melodic techno tracks', 'electronic dance classics'], instrumentalOk: true },
  { id: 'mpb', label: 'MPB', subs: ['Bossa Nova', 'Nova MPB', 'Tropicália', 'Acústico'], color: '#047857', queries: ['mpb classicos essenciais', 'nova mpb melhores musicas', 'bossa nova essenciais', 'tropicalia mpb sucessos'] },
  { id: 'rnb', label: 'R&B / Soul', subs: ['Neo Soul', 'R&B Moderno', 'Soul Clássico'], color: '#c2410c', queries: ['r&b modern hits', 'neo soul essentials', 'classic soul r&b songs', 'chill r&b playlist'] },
  { id: 'lofi', label: 'Lo-fi / Chill', subs: ['Lo-fi Beats', 'Ambient', 'Chillhop'], color: '#0e7490', queries: ['chillhop lofi beats', 'lofi hip hop study tracks', 'ambient chill electronic', 'jazzy lofi beats'], instrumentalOk: true },
  { id: 'sertanejo', label: 'Sertanejo', subs: ['Universitário', 'Raiz', 'Modão', 'Feminejo'], color: '#4d7c0f', queries: ['sertanejo universitario hits', 'sertanejo raiz modao', 'feminejo sucessos', 'sertanejo mais tocadas'] },
  { id: 'funk', label: 'Funk', subs: ['Funk Carioca', 'Funk Melody', 'Pop Funk', 'Consciente'], color: '#9f1239', queries: ['funk brasil hits', 'funk melody classicos', 'funk consciente sucessos', 'pop funk brasil'] },
  { id: 'pagode', label: 'Pagode / Samba', subs: ['Pagode 90', 'Pagode Atual', 'Samba de Raiz'], color: '#b45309', queries: ['pagode anos 90 classicos', 'pagode atual sucessos', 'samba de raiz classicos', 'roda de samba essenciais'] },
  { id: 'forro', label: 'Forró / Piseiro', subs: ['Piseiro', 'Forró Universitário', 'Xote'], color: '#0f766e', queries: ['forro pe de serra classicos', 'piseiro hits brasil', 'forro universitario sucessos', 'xote forro tradicional'] },
  { id: 'metal', label: 'Metal', subs: ['Heavy Metal', 'Nu Metal', 'Metalcore', 'Metal Melódico'], color: '#475569', queries: ['heavy metal classics', 'nu metal hits', 'melodic metal essentials', 'modern metalcore songs'] },
  { id: 'punk', label: 'Punk / Emo', subs: ['Pop Punk', 'Hardcore', 'Emo'], color: '#991b1b', queries: ['pop punk classics 2000s', 'punk rock essentials', 'emo rock hits', 'skate punk hardcore'] },
  { id: 'jazz', label: 'Jazz / Blues', subs: ['Jazz Clássico', 'Smooth Jazz', 'Blues'], color: '#1e3a5f', queries: ['classic jazz essentials', 'smooth jazz saxophone', 'blues guitar classics', 'modern jazz quartet'], instrumentalOk: true },
  { id: 'reggae', label: 'Reggae / Ska', subs: ['Roots Reggae', 'Reggae Nacional', 'Dub'], color: '#15803d', queries: ['roots reggae classics', 'reggae nacional brasil', 'bob marley roots reggae vibes', 'ska reggae hits'] },
  { id: 'latino', label: 'Latino / Reggaeton', subs: ['Reggaeton', 'Pop Latino', 'Bachata'], color: '#9a3412', queries: ['reggaeton hits', 'pop latino exitos', 'bachata salsa clasicos', 'latin urban hits'] },
  { id: 'kpop', label: 'K-Pop / J-Pop', subs: ['K-Pop', 'City Pop', 'J-Rock / Anime'], color: '#a21caf', queries: ['kpop hits essentials', 'japanese city pop classics', 'jrock anime openings hits', 'kpop dance tracks'] },
  { id: 'country', label: 'Country / Folk', subs: ['Country Moderno', 'Indie Folk', 'Folk Clássico'], color: '#854d0e', queries: ['indie folk acoustic songs', 'modern country hits', 'classic folk rock songs', 'country acoustic ballads'] },
  { id: 'gospel', label: 'Gospel / Cristã', subs: ['Louvor', 'Adoração', 'Pop Cristão'], color: '#0369a1', queries: ['louvor e adoracao brasil', 'gospel nacional sucessos', 'worship christian music', 'pop cristao brasil'] },
  { id: 'classica', label: 'Clássica / Trilhas', subs: ['Clássica', 'Trilhas Sonoras', 'Piano'], color: '#334155', queries: ['epic film soundtrack scores', 'classical piano masterpieces', 'orchestral classical essentials', 'hans zimmer cinematic scores'], instrumentalOk: true },
]

export const INSTRUMENTAL_GENRES = new Set(GENRES.filter(g => g.instrumentalOk).map(g => g.id))

const raw: [string, string, string, string, Mood[], number, string, number][] = [
  // Rock
  ['Do I Wanna Know?', 'Arctic Monkeys', 'rock', 'Indie', ['foco', 'energia'], 0.6, 'bpOSxM0rNPM', 272],
  ['R U Mine?', 'Arctic Monkeys', 'rock', 'Indie', ['energia', 'treino'], 0.85, 'ngzC_8zqInk', 202],
  ['505', 'Arctic Monkeys', 'rock', 'Indie', ['triste', 'relaxar'], 0.45, 'qU9mHegkTc4', 253],
  ['Smells Like Teen Spirit', 'Nirvana', 'rock', 'Grunge', ['energia', 'treino'], 0.95, 'hTWKbfoikeg', 301],
  ['Come As You Are', 'Nirvana', 'rock', 'Grunge', ['foco'], 0.6, 'vabnZ9-ex7o', 219],
  ['The Less I Know The Better', 'Tame Impala', 'rock', 'Alternativo', ['festa', 'relaxar'], 0.65, 'O2lzmpEs29M', 216],
  ['Let It Happen', 'Tame Impala', 'rock', 'Alternativo', ['foco', 'energia'], 0.7, 'pFptt7Cargc', 467],
  ['Bohemian Rhapsody', 'Queen', 'rock', 'Clássico', ['energia'], 0.7, 'fJ9rUzIMcZQ', 355],
  ['Seven Nation Army', 'The White Stripes', 'rock', 'Alternativo', ['treino', 'energia'], 0.9, '0J2QdDbelmY', 231],
  ['Mr. Brightside', 'The Killers', 'rock', 'Indie', ['festa', 'energia'], 0.9, 'gGdGFtwCNBE', 222],
  ['Tempo Perdido', 'Legião Urbana', 'rock', 'Rock Nacional', ['triste', 'foco'], 0.55, 'tI9kSZgMLsc', 235],
  // Pop
  ['Blinding Lights', 'The Weeknd', 'pop', 'Synthpop', ['energia', 'treino', 'festa'], 0.9, '4NRXx6U8ABQ', 200],
  ['Save Your Tears', 'The Weeknd', 'pop', 'Synthpop', ['festa', 'relaxar'], 0.7, 'XXYlFuWEuKI', 215],
  ['Levitating', 'Dua Lipa', 'pop', 'Dance Pop', ['festa', 'energia'], 0.88, 'TUVcZfQe-Kw', 203],
  ["Don't Start Now", 'Dua Lipa', 'pop', 'Dance Pop', ['treino', 'festa'], 0.9, 'oygrmJFKYZY', 183],
  ['drivers license', 'Olivia Rodrigo', 'pop', 'Pop Atual', ['triste'], 0.3, 'ZmDBbnmKpqQ', 242],
  ['good 4 u', 'Olivia Rodrigo', 'pop', 'Pop Atual', ['treino', 'energia'], 0.92, 'gNi_6U5Pm_o', 178],
  ['Anti-Hero', 'Taylor Swift', 'pop', 'Synthpop', ['foco', 'relaxar'], 0.6, 'b1kbLwvqugk', 200],
  // Hip-Hop / Rap
  ['HUMBLE.', 'Kendrick Lamar', 'hiphop', 'Conscious', ['treino', 'energia'], 0.9, 'tvTRZJ-4EyI', 177],
  ['Alright', 'Kendrick Lamar', 'hiphop', 'Conscious', ['energia', 'foco'], 0.75, 'Z-48u_uWMHY', 219],
  ['SICKO MODE', 'Travis Scott', 'hiphop', 'Trap', ['treino', 'festa'], 0.88, '6ONRf7h3Mdk', 312],
  ['goosebumps', 'Travis Scott', 'hiphop', 'Trap', ['festa', 'relaxar'], 0.65, 'Dst9gZkq1a8', 243],
  ['N.Y. State of Mind', 'Nas', 'hiphop', 'Boom Bap', ['foco'], 0.65, 'hI8A14Qcv68', 294],
  ['Lose Yourself', 'Eminem', 'hiphop', 'Boom Bap', ['treino', 'energia'], 0.95, '_Yhyp-_hX2s', 326],
  ['Negro Drama', 'Racionais MCs', 'hiphop', 'Rap Nacional', ['foco', 'triste'], 0.7, 'tWSr-NDZI4s', 413],
  // Eletrônica
  ['One More Time', 'Daft Punk', 'eletronica', 'House', ['festa', 'energia'], 0.9, 'FGBhQbmPwH8', 320],
  ['Get Lucky', 'Daft Punk', 'eletronica', 'House', ['festa', 'relaxar'], 0.75, '5NV6Rdv1a3I', 248],
  ['Nightcall', 'Kavinsky', 'eletronica', 'Synthwave', ['foco', 'relaxar'], 0.55, 'MV_3Dpw-BRY', 258],
  ['Midnight City', 'M83', 'eletronica', 'Synthwave', ['energia', 'foco'], 0.8, 'dX3k_QDnzHE', 243],
  ['Strobe', 'deadmau5', 'eletronica', 'Techno', ['foco', 'relaxar'], 0.5, 'tKi9Z-f6qX4', 637],
  // MPB
  ['Garota de Ipanema', 'Tom Jobim', 'mpb', 'Bossa Nova', ['relaxar', 'foco'], 0.3, 'KJzBxJ8ExRk', 324],
  ['Chega de Saudade', 'João Gilberto', 'mpb', 'Bossa Nova', ['relaxar', 'triste'], 0.25, 'Y0a0QuLEC8A', 124],
  ['Trem-Bala', 'Ana Vilela', 'mpb', 'Nova MPB', ['triste', 'relaxar'], 0.3, 'sWhy1VcvvgY', 181],
  ['Velha Infância', 'Tribalistas', 'mpb', 'Nova MPB', ['relaxar'], 0.4, 'zwqrmEMB0wc', 275],
  ['Sozinho', 'Caetano Veloso', 'mpb', 'Tropicália', ['relaxar', 'triste'], 0.45, 'j9UbE1slI-Q', 164],
  ['Ainda Gosto Dela', 'Skank', 'mpb', 'Acústico', ['foco'], 0.55, 'FBVV13YiBCc', 221],
  // R&B / Soul
  ['Redbone', 'Childish Gambino', 'rnb', 'Neo Soul', ['relaxar', 'foco'], 0.45, 'nxuzYWcY2O0', 327],
  ['Thinkin Bout You', 'Frank Ocean', 'rnb', 'R&B Moderno', ['triste', 'relaxar'], 0.35, '6JHu3b-pbh8', 201],
  ['Kill Bill', 'SZA', 'rnb', 'R&B Moderno', ['festa', 'relaxar'], 0.6, 'MSRcC626prw', 153],
  ['Snooze', 'SZA', 'rnb', 'R&B Moderno', ['relaxar'], 0.45, 'Sv5yCzPCkv8', 204],
  // Lo-fi / Chill
  ['Snowfall', 'Øneheart', 'lofi', 'Lo-fi Beats', ['foco', 'relaxar'], 0.2, 'LlN8MPS7KQs', 124],
  ['Rainy Night Tokyo', 'Kupla', 'lofi', 'Chillhop', ['foco', 'triste'], 0.2, 'rUxyKA_-grg', 180],
  ['Weightless', 'Marconi Union', 'lofi', 'Ambient', ['relaxar', 'foco'], 0.1, 'UfcAVejslrU', 480],
  // Sertanejo
  ['Evidências', 'Chitãozinho & Xororó', 'sertanejo', 'Raiz', ['triste', 'festa'], 0.5, 'ePjtnSPFWK8', 280],
  ['Atrasadinha', 'Felipe Araújo', 'sertanejo', 'Universitário', ['festa'], 0.75, 'M76qUQTt_Sw', 171],
  ['Batom de Cereja', 'Israel & Rodolffo', 'sertanejo', 'Universitário', ['festa', 'energia'], 0.8, '3vYeQLJ2as4', 178],
  ['Infiel', 'Marília Mendonça', 'sertanejo', 'Feminejo', ['triste', 'festa'], 0.65, 'eCyMh-mZ1B0', 210],
  // Funk
  ['Bum Bum Tam Tam', 'MC Fioti', 'funk', 'Funk Carioca', ['festa', 'treino'], 0.92, '_P7S2lKif-A', 214],
  ['Vai Malandra', 'Anitta', 'funk', 'Pop Funk', ['festa', 'energia'], 0.9, 'kDhptBT_-VI', 181],
  ['Glamurosa', 'MC Marcinho', 'funk', 'Funk Melody', ['festa', 'relaxar'], 0.72, 'am3U2a_wpV4', 207],
  // Pagode / Samba
  ['Cheia de Manias', 'Raça Negra', 'pagode', 'Pagode 90', ['festa', 'triste'], 0.65, 'Db3Zzd5D-E8', 211],
  ['Deixa Acontecer', 'Grupo Revelação', 'pagode', 'Pagode Atual', ['festa', 'relaxar'], 0.6, 'c4XeTP11EI8', 386],
  ['O Show Tem Que Continuar', 'Fundo de Quintal', 'pagode', 'Samba de Raiz', ['festa', 'energia'], 0.68, '_0mAeu8s5eA', 156],
  // Forró / Piseiro
  ['Xote dos Milagres', 'Falamansa', 'forro', 'Forró Universitário', ['festa', 'energia'], 0.75, 'chwyjJbcs1Y', 270],
  ['Meu Pedaço de Pecado', 'João Gomes', 'forro', 'Piseiro', ['festa', 'triste'], 0.7, 'H1DEczvTjgE', 161],
  ['Asa Branca', 'Luiz Gonzaga', 'forro', 'Xote', ['relaxar', 'foco'], 0.45, 'zsFSHg2hxbc', 182],
  // Metal
  ['Enter Sandman', 'Metallica', 'metal', 'Heavy Metal', ['treino', 'energia'], 0.95, 'CD-E-LDc384', 331],
  ['In The End', 'Linkin Park', 'metal', 'Nu Metal', ['energia', 'triste'], 0.85, 'eVTXPUF4Oz4', 216],
  ['Chop Suey!', 'System Of A Down', 'metal', 'Nu Metal', ['treino', 'energia'], 0.96, 'CSvFpBOe8eY', 210],
  // Punk / Emo
  ['All The Small Things', 'blink-182', 'punk', 'Pop Punk', ['festa', 'energia'], 0.88, '9Ht5RZpzPqw', 168],
  ['Welcome to the Black Parade', 'My Chemical Romance', 'punk', 'Emo', ['energia', 'triste'], 0.86, 'RRKJiM9Njr8', 311],
  ['Basket Case', 'Green Day', 'punk', 'Pop Punk', ['treino', 'energia'], 0.92, 'NUTGr5t3MoY', 181],
  // Jazz / Blues
  ['Take Five', 'Dave Brubeck', 'jazz', 'Jazz Clássico', ['foco', 'relaxar'], 0.35, 'vmDDOFXSgAs', 324],
  ['So What', 'Miles Davis', 'jazz', 'Jazz Clássico', ['foco', 'relaxar'], 0.3, 'ylXk1LBvIqU', 562],
  ['The Thrill Is Gone', 'B.B. King', 'jazz', 'Blues', ['triste', 'relaxar'], 0.4, 'oica5jG7FpU', 324],
  // Reggae / Ska
  ['Three Little Birds', 'Bob Marley', 'reggae', 'Roots Reggae', ['relaxar', 'festa'], 0.45, 'HNBCVM4KbUM', 180],
  ['Quero Ser Feliz Também', 'Natiruts', 'reggae', 'Reggae Nacional', ['relaxar', 'festa'], 0.55, 'i1Nm-MJ313w', 218],
  ['Could You Be Loved', 'Bob Marley', 'reggae', 'Roots Reggae', ['festa', 'energia'], 0.72, '1ti2YCFgCoI', 237],
  // Latino / Reggaeton
  ['Tití Me Preguntó', 'Bad Bunny', 'latino', 'Reggaeton', ['festa', 'treino'], 0.88, 'Cr8K88UcO0s', 243],
  ['Despacito', 'Luis Fonsi', 'latino', 'Pop Latino', ['festa', 'energia'], 0.82, 'kJQP7kiw5Fk', 229],
  ['Dákiti', 'Bad Bunny', 'latino', 'Reggaeton', ['festa', 'relaxar'], 0.75, 'TmKh7lAwnBI', 205],
  // K-Pop / J-Pop
  ['Dynamite', 'BTS', 'kpop', 'K-Pop', ['festa', 'energia'], 0.88, 'gdZLi9oWNZg', 199],
  ['Plastic Love', 'Mariya Takeuchi', 'kpop', 'City Pop', ['foco', 'relaxar'], 0.55, 'T_lC2O1oIew', 295],
  ['Idol', 'YOASOBI', 'kpop', 'J-Rock / Anime', ['energia', 'treino'], 0.92, 'ZRtdQ81jPUQ', 213],
  // Country / Folk
  ['Take Me Home, Country Roads', 'John Denver', 'country', 'Folk Clássico', ['relaxar', 'festa'], 0.5, '1vrEljMfXYo', 190],
  ['Ho Hey', 'The Lumineers', 'country', 'Indie Folk', ['relaxar', 'foco'], 0.55, 'zvCBSSwgtg4', 163],
  ['Fast Car', 'Luke Combs', 'country', 'Country Moderno', ['triste', 'relaxar'], 0.45, 'Fr7oYjnt3bM', 270],
  // Gospel / Cristã
  ['Oceans (Where Feet May Fail)', 'Hillsong UNITED', 'gospel', 'Adoração', ['relaxar', 'foco'], 0.35, 'dy9nwe9_xzw', 536],
  ['Ninguém Explica Deus', 'Preto no Branco', 'gospel', 'Louvor', ['relaxar', 'triste'], 0.4, 'LYsaKn8FRhc', 298],
  ['Lugar Secreto', 'Gabriela Rocha', 'gospel', 'Adoração', ['relaxar', 'foco'], 0.38, 'YnrN0o0lubM', 325],
  // Clássica / Trilhas
  ['Time', 'Hans Zimmer', 'classica', 'Trilhas Sonoras', ['foco', 'triste'], 0.3, 'RxabLA7UQ9k', 275],
  ['Clair de Lune', 'Claude Debussy', 'classica', 'Piano', ['relaxar', 'foco'], 0.15, 'CvFH_6DNRCY', 300],
  ['Experience', 'Ludovico Einaudi', 'classica', 'Clássica', ['foco', 'triste'], 0.4, '2MHsDNV9lgY', 315],
]

export const TRACKS: Track[] = raw.map(([title, artist, genre, sub, moods, energy, ytId, dur], i) => ({ id: 't' + i, title, artist, genre, sub, moods, energy, ytId, dur }))
export const ARTISTS = [...new Set(TRACKS.map((t) => t.artist))].map((name) => ({ name, genre: TRACKS.find((t) => t.artist === name)!.genre }))
export const thumb = (t: Track, q: 'hq' | 'mq' = 'hq') => `https://i.ytimg.com/vi/${t.ytId}/${q}default.jpg`
export const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
