"""Recipe library constants."""
DOMAIN = "hearthglance_recipes"
STORAGE_KEY = "hearthglance_recipes.library"
IMAGE_DIR = "hearthglance_recipes_images"
FIELDS = ("title", "text", "ingredients", "instructions", "yield", "prepTime",
          "cookTime", "totalTime", "notes", "nutrition", "link")

STORES = {
    "aldi": ("Aldi", "ALDI · Harmony, PA"),
    "costco": ("Costco", "Costco"),
    "walmart": ("Walmart", "Walmart"),
    "giant_eagle": ("Giant Eagle", "Giant Eagle"),
    "bilo": ("BiLo", "BiLo"),
}
