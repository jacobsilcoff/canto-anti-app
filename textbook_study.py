"""Schema for a private study pack attached to a textbook PDF."""

from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, model_validator


ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class StudyWord(BaseModel):
    target_text: ShortText
    source_text: ShortText
    romanization: str = Field(default="", max_length=200)


class StudyBlank(BaseModel):
    before: str = Field(default="", max_length=200)
    answer: ShortText
    after: str = Field(default="", max_length=200)
    hint: str = Field(default="", max_length=300)
    alternatives: list[ShortText] = Field(default_factory=list, max_length=8)


class StoryClip(BaseModel):
    text: ShortText  # The existing TTS endpoint supports 200 characters per clip.
    translation: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class ListeningClip(StoryClip):
    audio_mp3: str = Field(default="", max_length=512_000)
    romanization: str = Field(default="", max_length=700)
    section: str = Field(default="", max_length=100)


class GrammarPoint(BaseModel):
    pattern: ShortText
    explanation: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    example: StoryClip
    practice: list[StudyBlank] = Field(default_factory=list, max_length=12)


class StudyUnit(BaseModel):
    title: ShortText
    start: int = Field(ge=1)
    end: int = Field(ge=1)
    vocab: list[StudyWord] = Field(min_length=1, max_length=80)
    cloze: list[StudyBlank] = Field(default_factory=list, max_length=100)
    listening: list[ListeningClip] = Field(default_factory=list, max_length=60)
    grammar: list[GrammarPoint] = Field(default_factory=list, max_length=30)
    story_mp3: str = Field(default="", max_length=2_500_000)

    @model_validator(mode="after")
    def valid_pages(self):
        if self.end < self.start:
            raise ValueError("Unit page ranges must be in order.")
        if self.story_mp3 and not self.listening:
            raise ValueError("Full-story audio requires a transcript in the listening section.")
        return self


class StudyPack(BaseModel):
    version: Literal[1]
    title: ShortText
    lang: ShortText
    units: list[StudyUnit] = Field(min_length=1, max_length=60)
