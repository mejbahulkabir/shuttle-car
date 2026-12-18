<template>
  <div class="relative group cursor-pointer" :title="'Click to toggle: ' + seat.seat_no" @click="emit('toggle', seat)">
    <div
      class="seat-icon transition-transform hover:scale-110 active:scale-95"
      :style="{ backgroundImage: 'url(' + (seat.type === 'sleeper-pink' ? pinkSeatImg : seatImg) + ')' }"
    ></div>
    <span
      class="absolute inset-0 flex items-center justify-center text-[10px] font-bold pointer-events-none mt-2"
      :class="seat.type === 'sleeper-pink' ? 'text-gray-700' : 'text-white'"
    >
      {{ seat.seat_no }}
    </span>
  </div>
</template>

<script setup>
import seatImg from '@/assets/seats/seat.png'
import pinkSeatImg from '@/assets/seats/pink.png'

defineProps({
  seat: { type: Object, required: true },
})

const emit = defineEmits(['toggle'])
</script>

<style scoped>
.seat-icon {
  width: 50px;
  height: 50px;
  background-repeat: no-repeat;
  background-size: contain;
  background-position: center;
  margin-top: 5px;
}
</style>
