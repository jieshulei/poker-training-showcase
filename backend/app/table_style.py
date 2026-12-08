"""The immutable settings of one training table."""
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict

Tightness = Literal["tight", "balanced", "loose"]
Opening = Literal["small", "medium", "large"]

OPENING_BB = {"small": (2, 4), "medium": (4, 6), "large": (10, 20)}


@dataclass(frozen=True)
class TableStyle:
    tightness: Tightness
    opening: Opening
    version: Literal[1] = 1

    @property
    def opening_bb(self) -> tuple[int, int]:
        return OPENING_BB[self.opening]


class TableStylePayload(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    tightness: Tightness
    opening: Opening
    version: Literal[1]

    def to_style(self) -> TableStyle:
        return TableStyle(self.tightness, self.opening, self.version)
