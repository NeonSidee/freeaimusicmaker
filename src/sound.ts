// Turns what a person types in "Sound" into a description the music AI follows.
//
// The AI was taught with long, specific descriptions: genre, instruments, mood,
// the kind of voice. Two words like "hard metal" give it little to hold on to,
// and it drifts to a safe middle-of-the-road song. So when a genre is named,
// the things that make that genre what it is are added behind the person's own
// words: its instruments, its feel, a fitting voice and a fitting tempo. What
// the person wrote always comes first and is never changed or removed.

interface Genre {
  /** What people type. Matched as whole words; longer names win. */
  readonly names: readonly string[];
  /** The genre's usual name, put in when the person used another word for it. */
  readonly canon: string;
  /** Instruments and production that define the genre. */
  readonly sound: string;
  /** Mood and energy. */
  readonly feel: string;
  /** A voice that fits, used only when the song has words and no voice was described. */
  readonly voice: string;
  /** A usual tempo, used only when the person gave none. */
  readonly bpm: number;
}

const GENRES: readonly Genre[] = [
  { names: ["death metal", "black metal", "deathcore"], canon: "extreme metal", sound: "heavily distorted down-tuned guitars, tremolo riffs, blast beat drums, double-kick drums, thick bass", feel: "brutal, dark, relentless, very loud", voice: "harsh growled male vocals", bpm: 180 },
  { names: ["thrash metal", "thrash", "speed metal"], canon: "thrash metal", sound: "fast palm-muted distorted guitar riffs, shredding guitar solo, rapid double-kick drums, driving bass", feel: "aggressive, fast, intense, loud", voice: "shouted raspy male vocals", bpm: 180 },
  { names: ["metalcore", "nu metal", "nu-metal", "djent"], canon: "modern metal", sound: "down-tuned distorted guitars, heavy breakdowns, chugging riffs, punchy double-kick drums, thick bass", feel: "aggressive, heavy, intense, loud", voice: "screamed male vocals with a melodic chorus", bpm: 150 },
  { names: ["heavy metal", "hard metal", "power metal", "metal"], canon: "heavy metal", sound: "heavily distorted electric guitars, palm-muted riffs, screaming guitar solo, pounding double-kick drums, driving bass", feel: "aggressive, powerful, dark, intense, loud", voice: "powerful raspy male vocals", bpm: 160 },
  { names: ["hard rock", "arena rock", "glam rock"], canon: "hard rock", sound: "loud overdriven electric guitars, big guitar riffs, guitar solo, hard-hitting drums, driving bass", feel: "energetic, powerful, anthemic", voice: "gritty powerful male vocals", bpm: 130 },
  { names: ["pop punk", "pop-punk", "skate punk"], canon: "pop punk", sound: "fast power chords, bright distorted guitars, driving drums, punchy bass", feel: "energetic, youthful, catchy, upbeat", voice: "bright nasal male vocals", bpm: 170 },
  { names: ["punk rock", "hardcore punk", "punk"], canon: "punk rock", sound: "fast raw distorted power chords, pounding drums, driving bass, lo-fi garage production", feel: "raw, rebellious, fast, energetic", voice: "shouted snotty male vocals", bpm: 180 },
  { names: ["grunge"], canon: "grunge", sound: "sludgy distorted guitars, quiet verse and loud chorus, heavy drums, gritty bass", feel: "raw, moody, angsty", voice: "raspy strained male vocals", bpm: 115 },
  { names: ["emo", "post-hardcore"], canon: "emo rock", sound: "distorted guitars, twinkly guitar leads, driving drums, punchy bass", feel: "emotional, angsty, dramatic", voice: "emotional strained male vocals", bpm: 150 },
  { names: ["indie rock", "indie", "alternative rock", "alternative", "alt rock"], canon: "indie rock", sound: "jangly electric guitars, steady live drums, melodic bass, warm production", feel: "laid-back, heartfelt, melodic", voice: "relaxed male vocals", bpm: 120 },
  { names: ["classic rock", "rock and roll", "rock n roll", "rock'n'roll", "rock"], canon: "rock", sound: "overdriven electric guitars, guitar riffs, live drums, driving bass", feel: "energetic, powerful, driving", voice: "strong male vocals", bpm: 125 },
  { names: ["drill"], canon: "drill", sound: "sliding 808 bass, fast skittering hi-hats, hard snares, dark piano melody", feel: "dark, menacing, cold", voice: "aggressive male rap vocals", bpm: 142 },
  { names: ["phonk"], canon: "phonk", sound: "distorted 808 bass, cowbell melody, lo-fi chopped vocal samples, hard-hitting drums", feel: "dark, aggressive, gritty", voice: "pitched-down rap vocals", bpm: 130 },
  { names: ["trap"], canon: "trap", sound: "booming 808 bass, rapid rolling hi-hats, snappy snares and claps, dark synth melody", feel: "hard-hitting, dark, confident", voice: "male rap vocals with autotune ad-libs", bpm: 140 },
  { names: ["boom bap", "old school hip hop", "old school rap"], canon: "boom bap hip hop", sound: "dusty sampled drums, punchy kick and snare, jazzy piano sample, vinyl crackle, deep bass", feel: "gritty, laid-back, head-nodding", voice: "male rap vocals", bpm: 90 },
  { names: ["hip hop", "hip-hop", "hiphop", "rap"], canon: "hip hop", sound: "hard-hitting drum beat, deep 808 bass, crisp hi-hats, catchy synth hook", feel: "confident, rhythmic, punchy", voice: "male rap vocals", bpm: 95 },
  { names: ["lo-fi hip hop", "lofi hip hop", "lo-fi", "lofi", "chillhop"], canon: "lo-fi hip hop", sound: "mellow Rhodes piano chords, dusty laid-back drums, warm bass, vinyl crackle, tape hiss", feel: "relaxed, nostalgic, cozy, mellow", voice: "soft hushed vocals", bpm: 80 },
  { names: ["r&b", "rnb", "r and b", "rhythm and blues"], canon: "R&B", sound: "smooth electric piano, deep sub bass, crisp snaps and hi-hats, lush vocal harmonies", feel: "smooth, sensual, soulful", voice: "silky soulful vocals with runs", bpm: 85 },
  { names: ["neo soul", "neo-soul", "soul", "motown"], canon: "soul", sound: "warm electric piano, horn section, groovy bass, tight live drums, backing vocal harmonies", feel: "warm, heartfelt, groovy", voice: "powerful soulful vocals", bpm: 100 },
  { names: ["funk"], canon: "funk", sound: "slap bass, tight rhythm guitar with wah, punchy horn stabs, syncopated drums, clavinet", feel: "groovy, playful, danceable", voice: "energetic soulful male vocals", bpm: 108 },
  { names: ["disco", "nu disco", "nu-disco"], canon: "disco", sound: "four-on-the-floor kick, octave bassline, funky rhythm guitar, lush strings, open hi-hats", feel: "glittering, joyful, danceable", voice: "soaring female vocals", bpm: 120 },
  { names: ["deep house"], canon: "deep house", sound: "four-on-the-floor kick, warm deep bassline, soft chord stabs, shuffled hi-hats, airy pads", feel: "smooth, hypnotic, late-night", voice: "soft breathy vocals", bpm: 122 },
  { names: ["tech house", "house"], canon: "house", sound: "four-on-the-floor kick, punchy bassline, piano chord stabs, offbeat open hi-hats, claps", feel: "uplifting, groovy, danceable", voice: "soulful female vocals", bpm: 125 },
  { names: ["hard techno", "techno"], canon: "techno", sound: "pounding four-on-the-floor kick, rumbling bass, hypnotic synth loops, metallic hi-hats, industrial textures", feel: "dark, driving, hypnotic, relentless", voice: "sparse processed vocals", bpm: 135 },
  { names: ["psytrance", "trance"], canon: "trance", sound: "soaring supersaw synth leads, rolling bassline, four-on-the-floor kick, arpeggiated synths, big breakdown and build-up", feel: "euphoric, uplifting, energetic", voice: "airy ethereal female vocals", bpm: 138 },
  { names: ["dubstep", "riddim", "brostep"], canon: "dubstep", sound: "massive wobble bass, heavy growling bass drops, half-time drums, huge snare, tense build-ups", feel: "heavy, aggressive, dark", voice: "chopped processed vocals", bpm: 140 },
  { names: ["drum and bass", "drum & bass", "drum n bass", "drum'n'bass", "dnb", "d&b", "jungle", "liquid dnb"], canon: "drum and bass", sound: "fast breakbeat drums, rolling sub bass, chopped amen break, atmospheric pads, sharp snares", feel: "fast, energetic, driving", voice: "soulful female vocals", bpm: 174 },
  { names: ["hardstyle", "hardcore techno", "gabber"], canon: "hardstyle", sound: "distorted pounding kick drum, screeching synth leads, reverse bass, big euphoric melody", feel: "hard, euphoric, intense, very energetic", voice: "anthemic vocals", bpm: 150 },
  { names: ["future bass"], canon: "future bass", sound: "wide detuned synth chords, pitched vocal chops, punchy trap-style drums, deep sub bass", feel: "bright, emotional, uplifting", voice: "sweet female vocals", bpm: 150 },
  { names: ["edm", "dance", "electro house", "big room", "club"], canon: "EDM", sound: "big synth leads, four-on-the-floor kick, punchy sidechained bass, build-ups and drops, claps", feel: "energetic, euphoric, festival", voice: "catchy female vocals", bpm: 128 },
  { names: ["synthwave", "retrowave", "outrun", "synth pop", "synthpop", "synth-pop"], canon: "synthwave", sound: "analog synth arpeggios, gated reverb snare drums, pulsing synth bass, lush retro pads", feel: "nostalgic, neon, 80s, dreamy", voice: "smooth reverb-soaked vocals", bpm: 110 },
  { names: ["hyperpop"], canon: "hyperpop", sound: "glitchy distorted synths, blown-out 808 bass, pitched-up vocals, chaotic bright production", feel: "chaotic, bright, hyperactive", voice: "pitched-up autotuned vocals", bpm: 160 },
  { names: ["ambient", "drone"], canon: "ambient", sound: "slow evolving synth pads, soft drones, distant reverb, gentle textures, no drums", feel: "calm, spacious, floating, meditative", voice: "wordless airy vocals", bpm: 70 },
  { names: ["chillout", "chill", "downtempo", "trip hop", "trip-hop"], canon: "downtempo", sound: "slow laid-back beat, warm bass, soft electric piano, airy pads, subtle textures", feel: "relaxed, smooth, dreamy", voice: "soft breathy female vocals", bpm: 90 },
  { names: ["electronic", "electronica", "electro"], canon: "electronic", sound: "synthesizers, drum machine beat, pulsing synth bass, arpeggios", feel: "modern, rhythmic, sleek", voice: "processed vocals", bpm: 120 },
  { names: ["bebop", "swing", "big band", "jazz"], canon: "jazz", sound: "upright walking bass, brushed swing drums, piano comping, saxophone and trumpet solos", feel: "smooth, swinging, sophisticated", voice: "smoky jazz vocals", bpm: 120 },
  { names: ["bossa nova", "bossa"], canon: "bossa nova", sound: "nylon-string guitar with bossa rhythm, soft brushed percussion, upright bass, gentle piano", feel: "warm, breezy, relaxed", voice: "soft intimate vocals", bpm: 120 },
  { names: ["blues rock", "blues"], canon: "blues", sound: "expressive electric guitar licks with bends, shuffle drums, walking bass, harmonica, Hammond organ", feel: "soulful, gritty, heartfelt", voice: "raw gravelly male vocals", bpm: 90 },
  { names: ["bluegrass"], canon: "bluegrass", sound: "fast banjo picking, fiddle, mandolin, acoustic guitar, upright bass", feel: "lively, rootsy, bright", voice: "high harmony vocals", bpm: 130 },
  { names: ["country rock", "country pop", "country"], canon: "country", sound: "twangy electric guitar, acoustic guitar strumming, pedal steel guitar, fiddle, steady drums", feel: "heartfelt, warm, storytelling", voice: "twangy country vocals", bpm: 105 },
  { names: ["acoustic folk", "folk", "singer-songwriter", "singer songwriter"], canon: "folk", sound: "fingerpicked acoustic guitar, soft harmonica, light percussion, upright bass", feel: "warm, intimate, earthy", voice: "gentle natural vocals", bpm: 95 },
  { names: ["acoustic", "unplugged"], canon: "acoustic", sound: "strummed acoustic guitar, soft percussion, warm natural recording", feel: "intimate, warm, simple", voice: "gentle natural vocals", bpm: 95 },
  { names: ["dancehall"], canon: "dancehall", sound: "bouncy dancehall riddim, syncopated drums, deep bass, bright synth stabs", feel: "energetic, sunny, danceable", voice: "Jamaican patois toasting vocals", bpm: 100 },
  { names: ["reggae", "dub", "ska"], canon: "reggae", sound: "offbeat skank guitar chops, deep melodic bass, one-drop drums, organ bubble, horns", feel: "laid-back, sunny, groovy", voice: "relaxed male vocals with Jamaican flavour", bpm: 80 },
  { names: ["reggaeton", "latin trap", "perreo"], canon: "reggaeton", sound: "dembow drum rhythm, deep 808 bass, plucked synth melody, latin percussion", feel: "sensual, danceable, hot", voice: "male vocals with autotune", bpm: 95 },
  { names: ["salsa", "latin", "bachata", "cumbia", "merengue"], canon: "latin", sound: "congas and timbales, piano montuno, bright brass section, syncopated bass, guiro", feel: "festive, passionate, danceable", voice: "passionate vocals", bpm: 100 },
  { names: ["afrobeats", "afrobeat", "afro pop", "afropop", "amapiano"], canon: "afrobeats", sound: "syncopated afro percussion, log drum bass, bright guitar licks, shakers, warm synths", feel: "sunny, groovy, danceable", voice: "smooth melodic vocals", bpm: 108 },
  { names: ["k-pop", "kpop", "k pop"], canon: "K-pop", sound: "glossy synths, punchy dance beat, heavy bass drop, layered vocal harmonies, rap verse", feel: "bright, polished, high-energy", voice: "polished group vocals", bpm: 120 },
  { names: ["j-pop", "jpop", "j pop", "anime", "anime opening"], canon: "J-pop", sound: "bright synths, fast electric guitars, driving drums, strings, catchy melody", feel: "energetic, bright, uplifting", voice: "bright energetic female vocals", bpm: 150 },
  { names: ["gospel", "worship"], canon: "gospel", sound: "Hammond organ, piano, full choir, clapping, live drums and bass", feel: "uplifting, joyful, powerful", voice: "powerful lead vocals with a choir", bpm: 100 },
  { names: ["opera", "operatic"], canon: "opera", sound: "full orchestra, sweeping strings, dramatic brass, timpani", feel: "dramatic, grand, emotional", voice: "operatic vocals", bpm: 80 },
  { names: ["orchestral", "classical", "symphonic", "symphony"], canon: "orchestral", sound: "full symphony orchestra, sweeping strings, woodwinds, French horns, timpani", feel: "grand, elegant, emotional", voice: "classical choir", bpm: 90 },
  { names: ["cinematic", "epic", "film score", "soundtrack", "trailer"], canon: "cinematic", sound: "sweeping orchestral strings, booming percussion, powerful brass, choir, deep sub hits", feel: "epic, dramatic, building", voice: "epic choir", bpm: 100 },
  { names: ["piano ballad", "ballad"], canon: "ballad", sound: "expressive piano, soft strings, gentle drums that build", feel: "emotional, tender, slow", voice: "heartfelt emotional vocals", bpm: 70 },
  { names: ["celtic", "irish"], canon: "celtic folk", sound: "fiddle, tin whistle, bodhran, acoustic guitar, uilleann pipes", feel: "lively, earthy, spirited", voice: "clear folk vocals", bpm: 115 },
  { names: ["flamenco"], canon: "flamenco", sound: "fast flamenco guitar, hand claps, cajon, foot stomps", feel: "passionate, fiery, dramatic", voice: "passionate raw vocals", bpm: 120 },
  { names: ["bollywood", "indian"], canon: "Bollywood", sound: "tabla and dhol drums, sitar, lush strings, harmonium, bright synths", feel: "colourful, festive, romantic", voice: "expressive melodic vocals", bpm: 110 },
  { names: ["lullaby", "kids", "children", "nursery"], canon: "lullaby", sound: "music box, soft glockenspiel, gentle acoustic guitar, light strings", feel: "gentle, sweet, soothing", voice: "soft warm vocals", bpm: 75 },
  { names: ["christmas", "xmas", "holiday"], canon: "Christmas", sound: "sleigh bells, warm piano, strings, glockenspiel, choir", feel: "cozy, joyful, festive", voice: "warm crooning vocals", bpm: 110 },
  { names: ["dance pop", "dance-pop", "electropop", "pop"], canon: "pop", sound: "catchy synth hooks, punchy drums, bright modern production, deep bass", feel: "catchy, upbeat, polished", voice: "clear catchy vocals", bpm: 115 },
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wholeWord = (name: string) => new RegExp(`(^|[^a-z0-9])${escape(name)}($|[^a-z0-9])`, "i");

// Longest names first, so "death metal" is found before "metal"
const NAMES = GENRES.flatMap((genre) => genre.names.map((name) => ({ name, genre, pattern: wholeWord(name) }))).sort(
  (a, b) => b.name.length - a.name.length,
);

const VOICE = /\b(vocals?|voices?|sing(s|er|ers|ing)?|sung|male|female|man|woman|girl|boy|rap(per|ping|s)?|choir|duet|scream\w*|growl\w*|whisper\w*|falsetto|soprano|tenor|baritone|a ?cappella)\b/i;
const NO_VOICE = /\b(instrumental|no vocals?|without vocals?|no singing|beat only)\b/i;
const TEMPO = /\b(\d{2,3} ?bpm|slow|slower|slowly|fast|faster|uptempo|up-tempo|downtempo|mid-tempo|midtempo)\b/i;
// A mood the person chose themselves: the genre's usual mood is then left out, so the two can't clash
const MOOD = /\b(sad|happy|joyful|cheerful|slow|fast|calm|chill|chilled|soft|gentle|quiet|loud|emotional|dark|bright|upbeat|energetic|aggressive|angry|mellow|relax\w*|romantic|melanchol\w*|dreamy|epic|fun|funny|silly|scary|creepy|spooky|peaceful|tender|sweet|moody|uplifting|hopeful|lonely|nostalgic|sexy|sensual|intense|heavy|light|smooth|hard|dramatic|mysterious|playful|triumphant|sombre|somber|gloomy|bittersweet|wistful|serene|haunting|groovy|hype|danceable|motivat\w*|inspir\w*)\b/i;

const FILLER = new Set(["and", "with", "the", "song", "music", "track", "beat", "style", "in", "of", "for", "to", "some", "kind", "like", "about", "my", "me", "make", "want", "please", "vibe", "vibes", "type"]);

export interface Sound {
  /** What the music AI is given. */
  readonly caption: string;
  /** A tempo that fits the genre, when the person gave none. */
  readonly bpm: number | undefined;
  /** The genres recognised, in the order they were written. */
  readonly genres: readonly string[];
}

/** Genres named in the text, in the order they appear, each once. */
function genresIn(text: string): Genre[] {
  const found: { at: number; genre: Genre }[] = [];
  let rest = text.toLowerCase();
  for (const { name, genre, pattern } of NAMES) {
    const match = pattern.exec(rest);
    if (!match) continue;
    const at = match.index + match[1]!.length;
    // Blank it out so a shorter name inside it ("metal" in "death metal") is not found again
    rest = rest.slice(0, at) + " ".repeat(name.length) + rest.slice(at + name.length);
    if (!found.some((entry) => entry.genre === genre)) found.push({ at, genre });
  }
  return found.sort((a, b) => a.at - b.at).map((entry) => entry.genre);
}

/**
 * The description handed to the music AI for what a person typed.
 * `sung` says whether the song has words.
 */
export function describeSound(typed: string, sung: boolean): Sound {
  const text = typed.trim().replace(/\s+/g, " ");
  const genres = genresIn(text).slice(0, 2); // more than two would blur into mush
  if (genres.length === 0) return { caption: text, bpm: undefined, genres: [] };
  const [main, second] = genres as [Genre, Genre | undefined];
  const parts: string[] = [text];
  const lower = text.toLowerCase();
  // What the person wrote besides the genre names themselves
  let own = ` ${lower} `;
  for (const genre of genres) for (const name of genre.names) own = own.replace(wholeWord(name), "$1 $2");
  const ownWords = own.split(/[^a-z0-9&'-]+/).filter((word) => word.length > 1 && !FILLER.has(word));
  const bpm = TEMPO.test(text) ? undefined : main.bpm;
  // Someone who already described the sound in detail gets it left exactly as written
  if (ownWords.length >= 7) return { caption: text, bpm, genres: genres.map((genre) => genre.canon) };
  const add = (piece: string) => {
    // Skip what the person already said in their own words
    for (const item of piece.split(", ")) {
      if (!lower.includes(item.toLowerCase()) && !parts.includes(item)) parts.push(item);
    }
  };
  // The genre's usual name, when another word was used for it ("hard metal")
  if (!wholeWord(main.canon).test(lower)) add(main.canon);
  add(main.sound);
  if (second) add(second.sound.split(", ").slice(0, 2).join(", "));
  if (!MOOD.test(own)) add(main.feel);
  if (sung && !VOICE.test(text) && !NO_VOICE.test(text)) add(main.voice);
  return { caption: parts.join(", "), bpm, genres: genres.map((genre) => genre.canon) };
}
