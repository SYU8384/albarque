# Landing fonts

`fraunces-latin-variable.woff2` is the Latin subset of Fraunces (variable weight axis), copied
from the file `next/font/google` downloaded for the landing page, so builds no longer depend on
fonts.googleapis.com.

- Copyright: The Fraunces Project Authors (https://github.com/undercasetype/Fraunces)
- License: SIL Open Font License 1.1 (https://openfontlicense.org). The font is redistributed
  unmodified under that license; it may not be sold on its own.
- Used by `../landing-page.tsx` through `next/font/local` for the Latin display headlines. Latin
  Extended and Vietnamese glyphs fall back to Georgia, as in the locale stacks in `globals.css`.
