# What a unit is

This benchmark scores how a tool splits a Japanese sentence into units for a language learner, and the reading and dictionary form it gives each one. A unit is what a learner looks up and tracks: one dictionary word, with the endings and particles a tool may choose to keep on it.

The reference dictionary is [JMdict](https://www.edrdg.org/jmdict/j_jmdict.html).

## Three kinds of boundary

Every place between two characters is one of these:

- **Required cut** (`|` in the data). A tool that does not cut here gave two words as one.
- **Allowed cut** (`+`). A tool may cut here or not.
- **No cut** (no mark). A tool that cuts here split a word.

## Required cuts

1. **Between two words that each have their own JMdict entry.** `先週|東京`, `外国人|参政権`, `仕方+が|ない`.
2. **Between a て-form and a helper verb after it**: いる, しまう, みる, おく, いく, くる, やる, あげる, もらう, くれる, くださる, いただく, おる, ある. `行って|みる`, `飾って|ある`, `食べて|しまった`, `待って|いる`. A contracted form that cannot be split is not cut: `食べ+てる`, `寝+ちゃった`, `待っ+てろ`.
   Rule 2 holds even when JMdict lists the pair as one entry, such as 持って来る.
3. **Between a noun and する.** `救助|された`, `勉強|する`. JMdict lists 救助 but not 救助する.

## No cut

4. **Inside a word that JMdict lists as one entry.** Compounds: `電子部品`, `首相官邸`, `待ち合わせ+た`, `見かけ+た`. Potential verbs that JMdict lists: `使え+なく` (使える).
5. **Inside a name.** `小鳥遊`, `ニューヨーク・タイムズ`, `ジョン・F・ケネディ`.
6. **Inside a word written in Latin letters.** `Wi-Fi`, `iPhone`.

Rule 4 wins over the allowed cuts below. お茶 is one JMdict entry, so `お茶` has no cut, even though お is a prefix.

Two exceptions:

- **A particle or ending at the end of a JMdict word may be cut off.** `本当+に`, `先+に`, `こんな+に`, `の+に`, `に+は`, `だっ+け`. A learner loses nothing either way.
- **These suffixes may always be cut off**: たち, さん, 様, 中, ずつ, どおり, ごろ. `子供+たち`, `皆+さん`, `今日+中`.
- **Cuts inside a contracted ending are allowed**: `待っ+て+て`, `やっ+て+ん`.
- **An adjective that ends in ない may be cut before ない**, even when JMdict lists the whole adjective: `仕方+ない`, `いけ+ない`. Many tools read it as a verb or noun plus the ending ない, and a learner loses nothing either way.

## Allowed cuts

7. **Between a word and its endings and helper words**: inflection, auxiliary verbs, and the copula. `食べ+させ+られ+たく+なかっ+た`, `学生+です`, `静か+だ`.
8. **Before a particle.** `東京+に`, `いい+よ+ね`.
9. **Around a prefix or suffix** when the whole is not one JMdict entry. `小鳥遊+さん`, `東雲+駅`, `御手洗+部長`.
10. **Inside a number, and between a number and its counter.** `15+万+9800+円`, `3+人`. This holds even when JMdict lists the pair as one word, as it does 一本 and 四人: `一+本`. Between two separate numbers or dates the cut is required: `4+月|1+日`.
11. **Next to punctuation or a space.** This is automatic and is not marked in the data. The middle dot `・` and the hyphen `-` do not count as punctuation.

## Set phrases are not units

JMdict also lists idioms and set phrases such as 仕方がない, 足を洗う and 腹が立つ, with the part of speech "expression". Those are **phrases**, not units, and rule 4 does not apply to them. Their parts follow the rules above: `足+を|洗っ+た`. A tool that finds phrases is scored on them separately.

A found phrase must cover the listed span. It may also hold the endings and particles around it, up to the nearest required cut or punctuation mark. A grammar pattern with a slot for other words, such as なくていい (no need to), is marked `slot` in the data: its phrase may also hold the one word it attaches to, or a set phrase that ends in that word. So `入ることにした` and `気にしなくていい` count for ことにする and なくていい, but `軽音部に入ることにした` (joined the light-music club) does not, because the noun is not part of the pattern.

## Readings and dictionary forms

- **Reading**: the reading of the text in hiragana, as it is said in this sentence. `辛い` is つらい in 仕事も辛い. A reading in katakana is read as hiragana.
- **Dictionary form**: the form JMdict lists the word under. The data lists every spelling that counts as right: `["分かる", "わかる"]`.

## What is checked

The data marks the boundaries of every sentence. Readings, dictionary forms and phrases are checked only for the spans listed with each sentence. Those are the places where tools tend to go wrong.
